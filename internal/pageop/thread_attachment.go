package pageop

import (
	"context"
	"errors"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.ThreadAttachment, threadAttachment{d}) })
}

// threadAttachment is part of an attachment. The store opens no other file, and an attachment
// never changes.
type threadAttachment struct{ Deps }

func (threadAttachment) Normalize(a *pageapi.ThreadAttachmentArgs) error {
	if a.Path == "" {
		return errors.New("name an attachment with path")
	}
	return nil
}

const attachmentPart = 1 << 20

func (p threadAttachment) Read(ctx context.Context, a pageapi.ThreadAttachmentArgs) (out pageapi.AttachmentPart, err error) {
	res, err := answer(p.Thread.ReadAttachment(ctx, connect.NewRequest(&v1.ReadAttachmentRequest{Path: a.Path})))
	if err != nil {
		return out, err
	}
	data := res.GetData()
	start := int(a.Part) * attachmentPart
	if a.Part > 0 && start >= len(data) {
		return out, pageapi.Errorf(pageapi.Invalid, "there is no part %d", a.Part)
	}
	end := min(start+attachmentPart, len(data))
	return pageapi.AttachmentPart{MIME: res.GetMimeType(), Size: len(data), More: end < len(data), Contents: data[start:end]}, nil
}
