package pageapi

import "time"

// Artifacts: what agents made for the user to look at and keep.
var (
	// ArtifactList is artifact.list.
	ArtifactList = watch[ArtifactListArgs, ArtifactListResult]("artifact.list", AnyPage, "The artifacts that threads link: the pages, documents and images that agents made for the user, the latest change first.")
	// ArtifactEdit is artifact.edit.
	ArtifactEdit = action[ArtifactEditArgs, *Artifact]("artifact.edit", AnyPage, changes("artifact.list"), "Changes what an artifact says of itself, or which version is current. What is left out stays as it is.")
	// ArtifactSave is artifact.save.
	ArtifactSave = action[ArtifactSaveArgs, *Artifact]("artifact.save", AnyPage, changes("artifact.list"), "Puts an artifact in the library, or takes it out. In the library it stays when no thread links it, and its versions are kept.")
	// ArtifactDelete is artifact.delete.
	ArtifactDelete = action[ArtifactDeleteArgs, *ArtifactDeleted]("artifact.delete", AnyPage, changes("artifact.list"), "Deletes an artifact, its versions and its files in the artifacts folder. A file elsewhere, such as in a checkout, stays. Asks the user first.")
	// ThreadArtifactLink is thread.artifact.link.
	ThreadArtifactLink = action[ThreadArtifactLinkArgs, *ThreadArtifactLinked]("thread.artifact.link", AnyPage, changes("artifact.list"), "Links an artifact to a thread, or takes it off. It links itself when the thread attaches, edits or opens it. Once it was taken off, only an edit or the user does that.")

	// ArtifactOpen is artifact.open.
	ArtifactOpen = navigation[ArtifactOpenArgs, NavigationResult]("artifact.open", AnyPage, changes("artifact.list", "layout.get"), "Opens an artifact in a tab, or shows the tab it has. The thread whose tab the page is in links it.")
)

// ArtifactListArgs are artifact.list's. An artifact has to match all that is given.
type ArtifactListArgs struct {
	Artifact string `json:"artifact,omitempty" doc:"Only the one with this id. One that is not there is an error."`
	Thread   string `json:"thread,omitempty" doc:"Only those that the thread with this id links."`
	Project  string `json:"project,omitempty" doc:"Only those that a thread of this project links. An id, a name or an absolute path inside it."`
	Saved    *bool  `json:"saved,omitempty" doc:"true: only those in the library. false: only those not in it."`
	Limit    *int32 `json:"limit,omitempty" doc:"At most this many. 50 if left out, 200 at most."`
	After    string `json:"after,omitempty" doc:"next of the page before. The first page if left out."`
}

// ArtifactListResult is artifact.list's result.
type ArtifactListResult struct {
	Items []Artifact `json:"items"`
	More  bool       `json:"more" doc:"More come after these."`
	Next  string     `json:"next,omitempty" doc:"Give it as after for the page that follows. Left out on the last page."`
}

// ArtifactKind is what an artifact is.
type ArtifactKind string

// The values of ArtifactKind.
const (
	ArtifactPage     ArtifactKind = "page"
	ArtifactDocument ArtifactKind = "document"
	ArtifactImages   ArtifactKind = "images"
)

func (ArtifactKind) Values() []string {
	return []string{string(ArtifactPage), string(ArtifactDocument), string(ArtifactImages)}
}

// Artifact is something that an agent made for the user to look at and keep. No thread owns it:
// those that link it are equals, and each may edit it.
type Artifact struct {
	ID          string            `json:"id" doc:"Stays the same when its file is edited or moved."`
	Kind        ArtifactKind      `json:"kind" doc:"page: an HTML file. document: a Markdown file. images: one image or more."`
	Title       string            `json:"title" doc:"What somebody called it, else what its file does, else the file's name."`
	Description string            `json:"description,omitempty"`
	Icon        string            `json:"icon,omitempty" doc:"One of the app's icons for pages, such as chart or checklist."`
	Files       []string          `json:"files" doc:"Absolute paths. A page or a document has one."`
	Threads     []ArtifactThread  `json:"threads" doc:"The threads that link it, the oldest link first."`
	ProjectIDs  []string          `json:"projectIds" doc:"The projects that those threads work in. Those of the last one, once no thread links it."`
	CreatedAt   time.Time         `json:"createdAt,omitzero"`
	UpdatedAt   time.Time         `json:"updatedAt,omitzero" doc:"The last time that a thread attached or edited it, or that somebody changed what it says of itself."`
	Saved       bool              `json:"saved" doc:"In the library: it stays when no thread links it any more."`
	Current     int32             `json:"current,omitempty" doc:"The number of the version that its files are set to. Left out before the first save."`
	Versions    []ArtifactVersion `json:"versions" doc:"Every version it has, the oldest first, none before the first save. It has the 10 newest and the current one: older ones are deleted."`
}

// ArtifactVersion is a copy of an artifact's files at the end of a turn that changed them, or when
// it was saved. A page's version also keeps the files in its folder that it loads as it opens
// (styles, scripts, fonts, images, media), so that it opens as it looked; not what it fetches as
// it runs, nor what it stored. A change of only one of those files makes no version.
type ArtifactVersion struct {
	Number        int32     `json:"number" doc:"Never given twice for one artifact."`
	CreatedAt     time.Time `json:"createdAt,omitzero"`
	Size          int       `json:"size" doc:"In bytes, all of its files, not those beside a page."`
	ThreadID      string    `json:"threadId,omitempty" doc:"The thread whose turn made it. For a save, one in whose turn the files were edited, else the last that attached or edited it. Left out when none can be told, such as for a change made outside any turn."`
	Assets        int       `json:"assets,omitempty" doc:"For a page: how many files beside it, in its folder, that it loads the version keeps."`
	AssetsMissing int       `json:"assetsMissing,omitempty" doc:"For a page: how many files that it loads the version could not keep, which do not load when it is open: past 200 files or 64 MiB, above its folder or by an absolute path, protected, behind a link, or failed. Versions from before Code Foundry kept them have neither."`
}

// ArtifactLinkSource is why a thread links an artifact.
type ArtifactLinkSource string

func (ArtifactLinkSource) Values() []string {
	return []string{"attach", "edit", "open", "user", "manual", "child"}
}

// ArtifactThread is a thread that links an artifact.
type ArtifactThread struct {
	ThreadID    string             `json:"threadId"`
	Source      ArtifactLinkSource `json:"source" doc:"attach, edit and open: what the thread did with it. user: the user opened it from the thread or gave it to the thread. manual: linked by hand. child: a thread that this one made links it."`
	ViaThreadID string             `json:"viaThreadId,omitempty" doc:"With child: the thread that this one made, through which the link came."`
	LinkedAt    time.Time          `json:"linkedAt,omitzero"`
}

// ArtifactEditArgs are artifact.edit's.
type ArtifactEditArgs struct {
	Artifact    string  `json:"artifact" doc:"The artifact's id."`
	Title       *string `json:"title,omitempty" doc:"\"\" goes back to what its file calls itself."`
	Description *string `json:"description,omitempty" doc:"\"\" takes it away."`
	Icon        *string `json:"icon,omitempty" doc:"\"\" takes it away."`
	Version     *int32  `json:"version,omitempty" doc:"Makes this version current and writes it to the artifact's files. What they held is kept as a version first, if none has it."`
}

// ArtifactSaveArgs are artifact.save's. Give the artifact or a path.
type ArtifactSaveArgs struct {
	Artifact string `json:"artifact,omitempty" doc:"The artifact's id."`
	Path     string `json:"path,omitempty" doc:"Absolute: the file of a page, a document or an image, which becomes an artifact if it is none."`
	Saved    *bool  `json:"saved,omitempty" doc:"false takes it out of the library. One that no thread links then goes."`
}

// ArtifactDeleteArgs are artifact.delete's.
type ArtifactDeleteArgs struct {
	Artifact string `json:"artifact" doc:"The artifact's id."`
}

// ArtifactDeleted is artifact.delete's result.
type ArtifactDeleted struct {
	Deleted  []string `json:"deleted" doc:"Its files that were deleted: those in the artifacts folder."`
	Left     []string `json:"left" doc:"Its files that stay: those elsewhere, such as in a checkout, which are the user's."`
	Versions int      `json:"versions" doc:"How many of its versions were deleted."`
}

// ThreadArtifactLinkArgs are thread.artifact.link's.
type ThreadArtifactLinkArgs struct {
	Thread   Thread `json:"thread" doc:"The thread's id. A plugin's page in a thread's tab may leave it out, and it is then the tab's thread. Any other page names one."`
	Artifact string `json:"artifact" doc:"The artifact's id."`
	Linked   *bool  `json:"linked,omitempty" doc:"false takes it off the thread. The threads above keep theirs."`
}

// ThreadArtifactLinked is thread.artifact.link's result.
type ThreadArtifactLinked struct {
	ThreadID string   `json:"threadId"`
	Changed  bool     `json:"changed" doc:"false: the thread linked it already, or did not."`
	Artifact Artifact `json:"artifact"`
}

// ArtifactOpenArgs are artifact.open's.
type ArtifactOpenArgs struct {
	Artifact string `json:"artifact" doc:"The artifact's id."`
	Version  *int32 `json:"version,omitempty" doc:"An earlier version, read-only. Left out: the files as they are."`
	Focus    *bool  `json:"focus,omitempty" doc:"false: open its tab and leave the user where they are. If left out, they are taken there if they clicked."`
}

// PageExported is page.export's JSON.
type PageExported struct {
	Path     string   `json:"path"`
	Size     int      `json:"size"`
	Replaced bool     `json:"replaced"`
	Warnings []string `json:"warnings"`
}

// ArtifactAttached is artifact.attach's --json.
type ArtifactAttached struct {
	ThreadID string   `json:"threadId"`
	Artifact Artifact `json:"artifact"`
	ItemID   string   `json:"itemId" doc:"Its card in the thread's conversation."`
	Reused   bool     `json:"reused,omitempty" doc:"A card of it was added since the user last wrote, so there is no other: itemId is that one."`
	Warnings []string `json:"warnings" doc:"What a page misses to look and fit right, and what the thread should know of the card."`
}
