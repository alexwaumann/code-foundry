package pageapi

import "time"

// The user's files: everything the app's File tab reads, under the home folder and the temp
// folders, except a few places no page may read: Code Foundry's own data (its checkouts and
// pages are open), and in the home folder keys and the files where tools keep their tokens,
// such as ~/.ssh, ~/.npmrc and ~/.config/gh/hosts.yml. What a symlink leads to counts. A path
// that is refused, or outside those folders, is Invalid: the same call fails again, and
// NotFound would tell a page that the file is not there. A view of a File tab reads such a file
// in its tab once the user has shown it, and nothing else of it.
//
// file.open shows a file to the user, and tells the page nothing of it. file.write writes
// anywhere the user can, a key or a token too, but in Code Foundry's own data, and asks nobody.
var (
	// FileStat is file.stat.
	FileStat = watchForOpenPage[FileTarget, FileInfo]("file.stat", AnyPage, "What is at a path: a file, a folder or nothing. A watch tells when it is edited, replaced, removed or made, within about a second, and never has the contents. Anything else there, such as a pipe or a device, is invalid, and so is a path no page may read: keys and tokens in the home folder and Code Foundry's own data, but for the file that the user showed the view of its File tab.")
	// FileUnsaved is file.unsaved.
	FileUnsaved = read[FileTarget, UnsavedText]("file.unsaved", OwnFile, "What the user typed in the view's file and has not saved, which the app holds: the view's own hand-ins (file.edit), or another tab's or window's, also from before the view was opened. Not-found when there is none. Only a plugin's view of a File tab reads it, and only for that tab's file: everybody else learns from file.stat that there is some, and nothing more.")
	// FileRead is file.read.
	FileRead = read[FileReadArgs, FilePart]("file.read", AnyPage, "The contents of a file, or a part of it. The parts from next to next, until there is none, are the file byte for byte. Nothing at the path is not-found. A folder, a pipe and a device are invalid, and so is what file.stat refuses, except an image or a PDF that was sent to a thread: by the path that a message of thread.read has, it is read by offset, 1 MiB at most at once, and never changes.")

	// FileWrite is file.write.
	FileWrite = carryingAction[FileWriteArgs, *FileWritten]("file.write", AnyPage, changes("file.stat", "worktree.list"), "Writes a file, anywhere the user can but in Code Foundry's own data, and asks nobody. A file that is there is replaced only with its etag from file.stat or file.read, and only while it still has that etag. Otherwise the error is changed and nothing is written: its message has the etag the file has now. With create, the error is changed when anything is there. A symlink is written through, and the folder must be there. With saveAs the user picks the place in the Mac's save dialog, which asks them before it replaces a file, and the call waits for them: up to 10 minutes. It writes up to 1 MiB, of text or of bytes in base64, and the call carries that much however JSON escapes it.", takes(UserWait+CallTime))

	// FileEdit is file.edit.
	FileEdit = carryingAction[FileEditArgs, *FileEdited]("file.edit", OwnFile, changes("file.stat"), "Hands the app what the user typed in the view's file and has not saved, the whole text. The app holds it in memory only, never on disk, until it is saved (file.write without text) or dropped (file.discard), or the app stops: the tab's dot, the question before the tab closes or the app restarts, and the view that opens the file next all come from it. Only a plugin's view of a File tab hands it in, and only for that tab's file. Each hand-in answers with an etag for the next: one over an older etag is changed, as another tab or window handed in newer text; file.unsaved then has it. Unlike other actions, it needs no click or key press just before, so a view hands its text in again by itself when the app lost it: file.stat's unsaved turned false while its etag is still that of the version the text is typed over. A text that is the file's, as it was in the version that the text is typed over, holds nothing and drops what the view held; the answer then has the file's etag. The text may be up to 1 MiB, and the call carries that much however JSON escapes it.")
	// FileDiscard is file.discard.
	FileDiscard = action[FileDiscardArgs, *FileDiscarded]("file.discard", OwnFile, changes("file.stat"), "Drops what the user typed in the view's file and did not save, as they asked. With etag, only while the text is still that one: another tab's newer text stays, and the error is changed. Only a plugin's view of a File tab does it, and only for that tab's file.")

	// FileOpen is file.open.
	FileOpen = navigation[FileOpenArgs, NavigationResult]("file.open", AnyPage, changes("artifact.list", "layout.get"), "Opens a file in a tab of the app, in the viewer that the user has chosen, or shows its tab if it is open. A thread that opens an HTML page links it as an artifact. Nothing at the path is not-found, and a folder is invalid. A file that no page may read opens too: the user sees it, and the page is not told whether there is anything at that path.")
)

// FileTarget names a file or a folder.
type FileTarget struct {
	Path string `json:"path" doc:"Absolute, or relative to base. A path that is ~ or begins with ~/ is in the home folder. Any other ~ is a plain character."`
	Base string `json:"base,omitempty" doc:"The folder a relative path starts from, such as a checkout's: absolute, or with ~ as in path. A relative path needs it, since a page has no folder of its own. Any other path ignores it."`
}

// FileInfo is file.stat's result.
type FileInfo struct {
	Path        string    `json:"path" doc:"Absolute, spelled as the disk has it. Symlinks are not followed."`
	RealPath    string    `json:"realPath,omitempty" doc:"Where its symlinks lead. Left out when nothing is there."`
	Exists      bool      `json:"exists" doc:"False when nothing is there, also for a symlink to nothing. That is a value and no error, and a watch goes on."`
	Dir         bool      `json:"dir" doc:"A folder."`
	Size        int       `json:"size" doc:"In bytes. 0 for a folder."`
	ModifiedAt  time.Time `json:"modifiedAt,omitzero"`
	Etag        string    `json:"etag,omitempty" doc:"Another one after every change of the file. Compare it and give it to file.read, nothing else: what is in it may change."`
	MIME        string    `json:"mime,omitempty" doc:"By the name, else by the first bytes. Left out for a folder and for a file that cannot be opened."`
	Media       MediaKind `json:"media,omitempty" doc:"What shows it, if it is not text alone."`
	Viewable    bool      `json:"viewable" doc:"The app's viewer shows what is in it: text, also when it is cut, media, and a picture or a PDF of up to 32 MiB. False for a folder."`
	Mode        *int      `json:"mode,omitempty" doc:"Who may read, write and run it: the permission bits of where its symlinks lead, as a number, such as 420 (0644 in octal) for a file that its owner may read and write and everybody else read. Left out when nothing is there."`
	OutsideHome bool      `json:"outsideHome" doc:"It is in a temp folder or was reached through one, where other programs may replace it."`
	Editable    bool      `json:"editable" doc:"It may be edited in its File tab: file.open with edit opens it there to edit. False for what is no text as a whole, an image of any kind, more than 1 MiB, and a file the user may not write or the app does not, such as one in a temp folder."`
	Unsaved     bool      `json:"unsaved" doc:"The user typed in it in the app's editor and has not saved: their text is held in memory until they save it or drop it. What it is, and how much, nobody but the user sees. A file that is not there can have it too."`
	URL         string    `json:"url,omitempty" doc:"An address to show or load the file by, for src, fetch or a library that loads by address, such as an image, a video or a PDF: also for parts of the file (Range). Only a page's read has it, not a watch nor the command line, and it works for that page only and until it closes. It serves what is at the path when it is used, and is another one for another etag: watch file.stat and read it again when the etag changes. If it stops working while the page is open, as after Code Foundry restarts, read again. Left out for a folder, for nothing and for a file that cannot be opened."`
}

// MediaKind is the element or viewer a file that is not text alone needs.
type MediaKind string

func (MediaKind) Values() []string { return []string{"image", "pdf", "audio", "video"} }

// FileReadArgs are file.read's.
type FileReadArgs struct {
	FileTarget
	Offset int    `json:"offset,omitempty" doc:"The byte to begin at. One past the end gives an empty part at the end."`
	Length int    `json:"length,omitempty" doc:"The most bytes to read: 1 MiB if left out, and never more, but at least one character of a text. A part can be shorter, so go by next."`
	Tail   bool   `json:"tail,omitempty" doc:"Read the last length bytes in place of an offset, for text from the first line that begins in them."`
	Etag   string `json:"etag,omitempty" doc:"Only read the file as it was at this etag, from file.stat or an earlier part. If the file has another one, also when it changes during the read, the error is changed. Give it for every part after the first."`
	After  string `json:"after,omitempty" doc:"The mark of an earlier part, in place of an offset: go on where that part ended. Only if the file still has the bytes the mark stands for, so it has grown since or is the same. Otherwise it was cut or written anew, and the error is changed. Takes no offset and no tail. Give no etag to follow a file that grows."`
}

// FileContents is the contents of a file, or a part of them, as every read that gives them has
// them: file.read, diff.file and backdrop.read. Text is in text, and anything else is in contents
// as base64 with its mime. A result has one of the two, never both. Beside them a result has
// the file's size, its etag where it can change, and truncated where only its beginning is
// given; one that is read in parts has next.
type FileContents struct {
	MIME     string  `json:"mime,omitempty" doc:"What the file is, by its name, else by its first bytes. Left out when neither tells."`
	Text     *string `json:"text,omitempty" doc:"The file, or the part, as text, cut between characters. Empty for an empty file."`
	Contents []byte  `json:"contents,omitzero" doc:"The bytes in base64, in place of text: for a file that is no text, and for text that is not valid UTF-8."`
}

// FilePart is file.read's result.
type FilePart struct {
	Etag   string `json:"etag" doc:"The file's when the read began."`
	Size   int    `json:"size" doc:"The whole file's, in bytes. What is added to a file after the read began is not in the part, also with tail: read on from size without an etag to follow a log."`
	Offset int    `json:"offset" doc:"The byte the part begins at."`
	Next   int    `json:"next,omitempty" doc:"The byte to go on at. Left out when the part ends the file."`
	Mark   string `json:"mark" doc:"Stands for the bytes up to the end of this part: its own, and for a part read with after also those before it, 1 MiB at most. Give it as after to a later read. Change nothing in it."`
	Binary bool   `json:"binary" doc:"The file is not text, by its type or a zero byte near its start. Its parts have contents."`
	FileContents
}

// FileWriteArgs are file.write's. They have text or contents, one of the two, but for a plugin's
// view of a File tab that saves the text it handed in for that tab's file (file.edit): it gives
// neither. That save replaces the file the text was typed over, and the error is changed when the
// file changed since: etag, the file's now, then replaces it after all, and create makes it again.
type FileWriteArgs struct {
	FileTarget
	Text     *string `json:"text,omitempty" doc:"What the file is to hold, as text, written as UTF-8. Empty makes an empty file."`
	Contents string  `json:"contents,omitempty" doc:"What the file is to hold, as bytes in base64, in place of text."`
	Etag     string  `json:"etag,omitempty" doc:"The etag of the file that is there, from file.stat or file.read: it is replaced only while it has this one. Left out, a file that is there is not replaced."`
	Create   bool    `json:"create,omitempty" doc:"Make a new file: anything at the path is an error, also a file that appears during the write."`
	SaveAs   bool    `json:"saveAs,omitempty" doc:"Let the user pick the place in the Mac's save dialog, in the window in front. The dialog opens in path's folder with its name filled in, and asks the user before it replaces a file, so give no etag and no create. With text or contents only. Refused with no window open, and in a browser, which has no such dialog."`
	Tell     string  `json:"tell,omitempty" doc:"The id of a thread's request to edit the file, the one in the tab's location (ask.id): once the save stood, its thread is told that the file was saved, and the request ends. With neither text nor contents. When it had ended, or the thread could not be told, the file is saved all the same and the result's untold says why."`
	Saved    bool    `json:"saved,omitempty" doc:"With tell: write nothing, since the user saved the file after the request (ask.saved), and tell while the file is still what that save left. Otherwise the error is changed, and nobody is told."`
}

// FileWritten is file.write's result.
type FileWritten struct {
	Path      string `json:"path" doc:"Absolute, as asked, or with saveAs as the user picked it. Symlinks are not followed."`
	Etag      string `json:"etag" doc:"The file's now. Give it to the next file.write of this file."`
	Size      int    `json:"size" doc:"In bytes."`
	Created   bool   `json:"created" doc:"Nothing was there before."`
	Unsaved   bool   `json:"unsaved" doc:"The user has unsaved text of this file in the app's editor, which now shows that the file changed under it. Their text stays theirs: it is not written, and not lost."`
	Untold    string `json:"untold,omitempty" doc:"With tell: why the thread that asked was not told, such as that its request had ended or the thread was archived. The file is saved all the same. Left out when it was told."`
	Cancelled bool   `json:"cancelled,omitempty" doc:"With saveAs: the user closed the save dialog without saving. Nothing was written, and the rest is empty."`
}

// FileOpenArgs are file.open's.
type FileOpenArgs struct {
	FileTarget
	Line    int      `json:"line,omitempty" min:"1" doc:"The line to go to, counted from 1."`
	EndLine int      `json:"endLine,omitempty" min:"1" doc:"The last line of a range that begins at line, which the file's view may mark."`
	Edit    bool     `json:"edit,omitempty" doc:"Open it to edit, at the line: the view of its File tab hears of it in its location. A file that may not be edited (file.stat's editable), such as a binary one or one in a temp folder, opens to read, and the page is not told."`
	Look    FileLook `json:"look,omitempty" doc:"How the tab shows an HTML file: rendered, the page that it makes; source, its text in the viewer chosen for files. A tab of the file that is open changes where it is, the page's own when it is the file's view, and rendered ends its being open to edit, but not a thread's request to edit it. Invalid for any file but .html and .htm, and with edit."`
}

// FileLook is how a File tab shows an HTML file: the page that it makes, as the app runs it, or
// its source, in the viewer chosen for files.
type FileLook string

func (FileLook) Values() []string { return []string{"rendered", "source"} }

// FileEditArgs are file.edit's.
type FileEditArgs struct {
	FileTarget
	Text string `json:"text" doc:"The text, the whole file. Empty is an empty file."`
	Etag string `json:"etag,omitempty" doc:"What the text was typed over: the etag the last file.edit of this file gave, or file.unsaved's. For the first one the file's, from file.stat or file.read, and none for a file that is not there."`
}

// FileEdited is file.edit's result.
type FileEdited struct {
	Path string `json:"path" doc:"Absolute, where its symlinks lead."`
	Etag string `json:"etag" doc:"Stands for this text: give it to the next file.edit, file.discard or file.write of the file."`
}

// FileDiscardArgs are file.discard's.
type FileDiscardArgs struct {
	FileTarget
	Etag string `json:"etag,omitempty" doc:"Only while the text is this one, the etag that file.edit gave: newer text from another tab stays."`
}

// FileDiscarded is file.discard's result.
type FileDiscarded struct {
	Path      string `json:"path" doc:"Absolute, where its symlinks lead."`
	Discarded bool   `json:"discarded" doc:"False when the file had no unsaved text."`
}

// UnsavedText is file.unsaved's result.
type UnsavedText struct {
	Path string `json:"path" doc:"Absolute, where its symlinks lead."`
	Text string `json:"text" doc:"The text, the whole file."`
	Etag string `json:"etag" doc:"Stands for this text: give it to the next file.edit, file.discard or file.write of the file."`
	Base string `json:"base,omitempty" doc:"The etag of the file the text was typed over. Left out for a file that was not there."`
}
