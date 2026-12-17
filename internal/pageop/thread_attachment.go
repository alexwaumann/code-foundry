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
	from := int(a.Offset)
	if from > len(data) {
		return out, pageapi.Errorf(pageapi.Invalid, "the attachment has only %d bytes", len(data))
	}
	to := min(from+attachmentPart, len(data))
	out = pageapi.AttachmentPart{FileContents: pageapi.FileContents{MIME: res.GetMimeType(), Contents: data[from:to]}, Size: int32(len(data))}
	if to < len(data) {
		out.Next = int32(to)
	}
	return out, nil
}
