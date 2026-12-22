package registry

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

// Release is a plugin release on GitHub, found by the tarball naming convention, for a
// direct install (`plugin install <owner>/<repo>[@vX.Y.Z]`).
type Release struct {
	Repo, Tag string
	// Name and Version come from the tarball's name: <name>-<version>-<os>-<arch>.tar.gz.
	Name, Version string
	// Asset is this platform's tarball; SHA256 is from the release's ChecksumsFile.
	Asset Artifact
	// AssetName is the tarball's file name.
	AssetName string
}

// ChecksumsFile is the release asset with the SHA-256 of each tarball. A release without it is
// not installed. Its lines are `<sha256>  <file>` (pluginpack, sha256sum and shasum -a 256
// write them).
const ChecksumsFile = "checksums.txt"

// ParseRepoRef reads "<owner>/<repo>[@<tag>]".
func ParseRepoRef(ref string) (repo, tag string, ok bool) {
	repo, tag, _ = strings.Cut(ref, "@")
	return repo, tag, repoPattern.MatchString(repo)
}

// ResolveRelease finds the plugin tarball for platform in a release of repo: the one
// tagged tag, or the latest release when tag is empty. The tarball's name gives the
// plugin's name and version, and ChecksumsFile its hash.
func (f Fetcher) ResolveRelease(ctx context.Context, repo, tag, platform, tmpDir string) (Release, error) {
	args := []string{"release", "view"}
	if tag != "" {
		args = append(args, tag)
	}
	args = append(args, "-R", repo, "--json", "tagName,assets")
	out, err := f.Gh.Run(ctx, args...)
	if errors.Is(err, ErrNotFound) {
		what := "published release"
		if tag != "" {
			what = "release " + tag
		}
		return Release{}, fmt.Errorf("%w: %s has no %s (or no access with your gh login)", ErrNotFound, repo, what)
	}
	if err != nil {
		return Release{}, err
	}
	var rel struct {
		TagName string `json:"tagName"`
		Assets  []struct {
			Name string `json:"name"`
			URL  string `json:"url"`
		} `json:"assets"`
	}
	if err := json.Unmarshal(out, &rel); err != nil {
		return Release{}, fmt.Errorf("gh release view %s: %w", repo, err)
	}
	version := strings.TrimPrefix(rel.TagName, "v")
	if !ValidVersion(version) {
		return Release{}, fmt.Errorf("release %s of %s: the tag is not v<semver>", rel.TagName, repo)
	}
	suffix := "-" + version + "-" + strings.ReplaceAll(platform, "/", "-") + ".tar.gz"
	re := regexp.MustCompile(`^([a-z0-9][a-z0-9-]{0,63})` + regexp.QuoteMeta(suffix) + `$`)
	r := Release{Repo: repo, Tag: rel.TagName, Version: version}
	urls := map[string]string{}
	for _, a := range rel.Assets {
		urls[a.Name] = a.URL
		m := re.FindStringSubmatch(a.Name)
		if m == nil {
			continue
		}
		if r.AssetName != "" {
			return Release{}, fmt.Errorf("release %s of %s has two %s tarballs: %s and %s", rel.TagName, repo, platform, r.AssetName, a.Name)
		}
		r.Name, r.AssetName, r.Asset.URL = m[1], a.Name, a.URL
	}
	if r.AssetName == "" {
		return Release{}, fmt.Errorf("%w: release %s of %s has no <name>%s tarball", ErrNotFound, rel.TagName, repo, suffix)
	}
	if _, ok := ParseReleaseURL(r.Asset.URL); !ok {
		// gh gives the browser download URL; build it when it did not.
		r.Asset.URL = "https://github.com/" + repo + "/releases/download/" + rel.TagName + "/" + r.AssetName
	}
	u, ok := urls[ChecksumsFile]
	if !ok {
		return Release{}, fmt.Errorf("release %s of %s has no %s, so the download cannot be checked: its author has to add one with the SHA-256 of each tarball (pluginpack writes it)", rel.TagName, repo, ChecksumsFile)
	}
	if _, isRelease := ParseReleaseURL(u); !isRelease {
		u = "https://github.com/" + repo + "/releases/download/" + rel.TagName + "/" + ChecksumsFile
	}
	tmp, err := tempFile(tmpDir, "checksums-*")
	if err != nil {
		return Release{}, err
	}
	defer func() { _ = os.Remove(tmp) }()
	if err := f.Download(ctx, u, tmp, nil); err != nil {
		return Release{}, fmt.Errorf("%s of release %s: %w", ChecksumsFile, rel.TagName, err)
	}
	data, err := os.ReadFile(tmp)
	if err != nil {
		return Release{}, fmt.Errorf("%s of release %s: %w", ChecksumsFile, rel.TagName, err)
	}
	if r.Asset.SHA256, ok = FindChecksum(data, r.AssetName); !ok {
		return Release{}, fmt.Errorf("%s of release %s does not list %s", ChecksumsFile, rel.TagName, r.AssetName)
	}
	return r, nil
}

// LatestVersion is the version of repo's latest published release (its tag without the
// v), for the update check of a plugin installed straight from the repository: one
// `gh release view -R <repo> --json tagName`, no download.
func (f Fetcher) LatestVersion(ctx context.Context, repo string) (version, tag string, err error) {
	out, err := f.Gh.Run(ctx, "release", "view", "-R", repo, "--json", "tagName")
	if errors.Is(err, ErrNotFound) {
		return "", "", fmt.Errorf("%w: %s has no published release (or no access with your gh login)", ErrNotFound, repo)
	}
	if err != nil {
		return "", "", err
	}
	var rel struct {
		TagName string `json:"tagName"`
	}
	if err := json.Unmarshal(out, &rel); err != nil {
		return "", "", fmt.Errorf("gh release view %s: %w", repo, err)
	}
	version = strings.TrimPrefix(rel.TagName, "v")
	if !ValidVersion(version) {
		return "", "", fmt.Errorf("release %s of %s: the tag is not v<semver>", rel.TagName, repo)
	}
	return version, rel.TagName, nil
}

// FindChecksum finds file's SHA-256 in a checksums file: lines `<hex>  <file>` or
// `<hex> *<file>` (binary mode).
func FindChecksum(data []byte, file string) (string, bool) {
	sc := bufio.NewScanner(bytes.NewReader(data))
	for sc.Scan() {
		fields := strings.Fields(sc.Text())
		if len(fields) != 2 || !sha256Hex.MatchString(strings.ToLower(fields[0])) {
			continue
		}
		name := strings.TrimPrefix(fields[1], "*")
		if name == file || filepath.Base(name) == file {
			return strings.ToLower(fields[0]), true
		}
	}
	return "", false
}
