//go:build windows

package watcher

import (
	"context"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"

	"vantaloom.dev/plugins/files/workspace/tree"
)

const notifyFilter = windows.FILE_NOTIFY_CHANGE_FILE_NAME |
	windows.FILE_NOTIFY_CHANGE_DIR_NAME |
	windows.FILE_NOTIFY_CHANGE_LAST_WRITE |
	windows.FILE_NOTIFY_CHANGE_SIZE |
	windows.FILE_NOTIFY_CHANGE_CREATION

// StartRecursiveWatch watches an entire directory tree on Windows using ONE single `ReadDirectoryChangesW`
// overlapped handle (`64 KiB` kernel buffer) with instant `< 1ms` cancellation on context close.
func StartRecursiveWatch(ctx context.Context, rootPath string, ignore *tree.IgnoreMatcher, coalescer *Coalescer) error {
	pathPtr, err := windows.UTF16PtrFromString(rootPath)
	if err != nil {
		return err
	}

	dirHandle, err := windows.CreateFile(
		pathPtr,
		windows.FILE_LIST_DIRECTORY,
		windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE,
		nil,
		windows.OPEN_EXISTING,
		windows.FILE_FLAG_BACKUP_SEMANTICS|windows.FILE_FLAG_OVERLAPPED,
		0,
	)
	if err != nil {
		return err
	}

	ioEvent, err := windows.CreateEvent(nil, 1, 0, nil)
	if err != nil {
		_ = windows.CloseHandle(dirHandle)
		return err
	}
	stopEvent, err := windows.CreateEvent(nil, 1, 0, nil)
	if err != nil {
		_ = windows.CloseHandle(ioEvent)
		_ = windows.CloseHandle(dirHandle)
		return err
	}

	go func() {
		<-ctx.Done()
		_ = windows.SetEvent(stopEvent)
	}()

	go func() {
		defer func() {
			_ = windows.CloseHandle(stopEvent)
			_ = windows.CloseHandle(ioEvent)
			_ = windows.CloseHandle(dirHandle)
		}()

		// 8-byte aligned 64 KiB notification buffer
		aligned := make([]uint64, 8192)
		buf := unsafe.Slice((*byte)(unsafe.Pointer(&aligned[0])), len(aligned)*8)
		handles := []windows.Handle{ioEvent, stopEvent}

		for {
			_ = windows.ResetEvent(ioEvent)
			var ov windows.Overlapped
			ov.HEvent = ioEvent

			err := windows.ReadDirectoryChanges(
				dirHandle,
				&buf[0],
				uint32(len(buf)),
				true,
				notifyFilter,
				nil,
				&ov,
				0,
			)
			if err != nil && err != windows.ERROR_IO_PENDING {
				return
			}

			waitRes, wErr := windows.WaitForMultipleObjects(handles, false, windows.INFINITE)
			if wErr != nil || waitRes != windows.WAIT_OBJECT_0 {
				_ = windows.CancelIoEx(dirHandle, &ov)
				var dummy uint32
				_ = windows.GetOverlappedResult(dirHandle, &ov, &dummy, true)
				return
			}

			var bytesReturned uint32
			gErr := windows.GetOverlappedResult(dirHandle, &ov, &bytesReturned, false)
			if gErr != nil {
				if gErr == windows.ERROR_NOTIFY_ENUM_DIR {
					coalescer.RecordOverflow()
					continue
				}
				return
			}
			if bytesReturned == 0 {
				coalescer.RecordOverflow()
				continue
			}

			parseFileNotifyBuffer(buf[:bytesReturned], ignore, coalescer)
		}
	}()

	return nil
}

func parseFileNotifyBuffer(buf []byte, ignore *tree.IgnoreMatcher, coalescer *Coalescer) {
	offset := uint32(0)
	for offset+12 <= uint32(len(buf)) {
		info := (*windows.FileNotifyInformation)(unsafe.Pointer(&buf[offset]))
		nameBytes := info.FileNameLength
		if offset+12+nameBytes > uint32(len(buf)) {
			break
		}
		if nameBytes > 0 {
			u16 := unsafe.Slice(&info.FileName, nameBytes/2)
			rel := strings.ReplaceAll(windows.UTF16ToString(u16), `\`, "/")
			if !shouldDropIgnoredEvent(rel, ignore) {
				coalescer.RecordPath(rel)
			}
		}
		if info.NextEntryOffset == 0 {
			break
		}
		offset += info.NextEntryOffset
	}
}

func shouldDropIgnoredEvent(rel string, ignore *tree.IgnoreMatcher) bool {
	if ignore == nil || rel == ".git" || strings.HasPrefix(rel, ".git/") {
		return false
	}
	// Check each path prefix segment against `.gitignore` so churn inside `node_modules/` or `.next/` is dropped at 0 cost!
	start := 0
	for i := 0; i < len(rel); i++ {
		if rel[i] == '/' {
			seg := rel[start:i]
			prefix := rel[:i]
			if ignore.ShouldIgnore(prefix, seg, true) {
				return true
			}
			start = i + 1
		}
	}
	leaf := rel[start:]
	return ignore.ShouldIgnore(rel, leaf, false)
}
