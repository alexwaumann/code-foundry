package command

import (
	"context"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// AttachmentBackend is the slice of ThreadService that takes a message's files.
type AttachmentBackend interface {
	StageAttachment(context.Context, *connect.Request[v1.StageAttachmentRequest]) (*connect.Response[v1.StageAttachmentResponse], error)
}

// attachmentsArg is the files that go with a message.
var attachmentsArg = ArgSpec{Name: "attachments", Type: Path, Repeatable: true,
	Description: "An image or PDF to send"}

// stageAttachments keeps a copy of each file of attachmentsArg for the thread, and returns the
// copies' paths. The composer has staged its files already, and those stay what they are.
func stageAttachments(ctx context.Context, b AttachmentBackend, a Args) ([]string, error) {
	files := a.String(attachmentsArg.Name)
	if files == "" {
		return nil, nil
	}
	var staged []string
	for file := range strings.SplitSeq(files, "\n") {
		res, err := b.StageAttachment(ctx, connect.NewRequest(&v1.StageAttachmentRequest{Path: file}))
		if err != nil {
			return nil, err
		}
		staged = append(staged, res.Msg.GetPath())
	}
	return staged, nil
}
