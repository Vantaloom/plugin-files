//go:build linux || android

package tree

import (
	"bytes"
	"encoding/binary"
	"io/fs"
	"os"
	"path/filepath"
	"sync"
	"syscall"
)

type rawDirEntry struct {
	name      string
	isDir     bool
	isSymlink bool
}

var linuxDirentBufPool = sync.Pool{
	New: func() any {
		b := make([]byte, 64*1024)
		return &b
	},
}

// readDirRawFast enumerates a directory on Linux/Android using raw `SYS_GETDENTS64` (`syscall.Getdents`)
// into a pooled 64 KiB buffer, extracting `d_type` directly from kernel dcache / ext4 / xfs / f2fs without
// per-file `lstat` syscalls or `fs.DirEntry` interface boxing.
func readDirRawFast(absDir string) ([]rawDirEntry, error) {
	fd, err := syscall.Open(absDir, syscall.O_RDONLY|syscall.O_DIRECTORY|syscall.O_CLOEXEC, 0)
	if err != nil {
		if errorsIsPermOrMissing(err) {
			return nil, nil
		}
		return nil, err
	}
	defer syscall.Close(fd)

	bufPtr := linuxDirentBufPool.Get().(*[]byte)
	buf := *bufPtr
	defer linuxDirentBufPool.Put(bufPtr)

	out := make([]rawDirEntry, 0, 32)
	for {
		n, gErr := syscall.Getdents(fd, buf)
		if gErr != nil {
			if gErr == syscall.EINTR {
				continue
			}
			if errorsIsPermOrMissing(gErr) {
				return out, nil
			}
			return nil, gErr
		}
		if n <= 0 {
			break
		}

		pos := 0
		for pos+19 <= n {
			reclen := int(binary.LittleEndian.Uint16(buf[pos+16 : pos+18]))
			if reclen < 19 || pos+reclen > n {
				break
			}
			dType := buf[pos+18]
			nameSlice := buf[pos+19 : pos+reclen]
			if nul := bytes.IndexByte(nameSlice, 0); nul >= 0 {
				nameSlice = nameSlice[:nul]
			}
			pos += reclen

			if len(nameSlice) == 0 || (len(nameSlice) == 1 && nameSlice[0] == '.') || (len(nameSlice) == 2 && nameSlice[0] == '.' && nameSlice[1] == '.') {
				continue
			}

			name := string(nameSlice)
			var isDir, isSym bool
			switch dType {
			case syscall.DT_DIR:
				isDir = true
			case syscall.DT_LNK:
				isSym = true
			case syscall.DT_UNKNOWN:
				if st, sErr := os.Lstat(filepath.Join(absDir, name)); sErr == nil {
					mode := st.Mode()
					isSym = mode&fs.ModeSymlink != 0
					isDir = st.IsDir() && !isSym
				}
			}
			out = append(out, rawDirEntry{
				name:      name,
				isDir:     isDir,
				isSymlink: isSym,
			})
		}
	}
	return out, nil
}

func errorsIsPermOrMissing(err error) bool {
	return err == syscall.ENOENT || err == syscall.EACCES || err == syscall.EPERM || err == syscall.ENOTDIR || os.IsPermission(err) || os.IsNotExist(err)
}
