//go:build darwin

package tree

import (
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

var darwinDirentBufPool = sync.Pool{
	New: func() any {
		b := make([]byte, 64*1024)
		return &b
	},
}

// readDirRawFast enumerates a directory on macOS (APFS / HFS+) using raw `__getdirentries64` (`syscall.ReadDirent`)
// into a pooled 64 KiB buffer, reading `Namlen` and `Type` (`DT_DIR`/`DT_LNK`) directly from APFS B-tree leaves
// with zero per-file `lstat` syscalls.
func readDirRawFast(absDir string) ([]rawDirEntry, error) {
	fd, err := syscall.Open(absDir, syscall.O_RDONLY|syscall.O_DIRECTORY|syscall.O_CLOEXEC, 0)
	if err != nil {
		if darwinPermOrMissing(err) {
			return nil, nil
		}
		return nil, err
	}
	defer syscall.Close(fd)

	bufPtr := darwinDirentBufPool.Get().(*[]byte)
	buf := *bufPtr
	defer darwinDirentBufPool.Put(bufPtr)

	out := make([]rawDirEntry, 0, 32)
	for {
		n, rErr := syscall.ReadDirent(fd, buf)
		if rErr != nil {
			if rErr == syscall.EINTR {
				continue
			}
			if darwinPermOrMissing(rErr) {
				return out, nil
			}
			return nil, rErr
		}
		if n <= 0 {
			break
		}

		// Darwin 64-bit `struct dirent`:
		// [0..8] Ino uint64, [8..16] Seekoff uint64, [16..18] Reclen uint16, [18..20] Namlen uint16, [20] Type uint8, [21..] Name
		pos := 0
		for pos+21 <= n {
			ino := binary.LittleEndian.Uint64(buf[pos : pos+8])
			reclen := int(binary.LittleEndian.Uint16(buf[pos+16 : pos+18]))
			namlen := int(binary.LittleEndian.Uint16(buf[pos+18 : pos+20]))
			if reclen < 21 || pos+reclen > n {
				break
			}
			dType := buf[pos+20]
			if ino == 0 || namlen == 0 || pos+21+namlen > pos+reclen {
				pos += reclen
				continue
			}
			nameSlice := buf[pos+21 : pos+21+namlen]
			pos += reclen

			if (namlen == 1 && nameSlice[0] == '.') || (namlen == 2 && nameSlice[0] == '.' && nameSlice[1] == '.') {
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

func darwinPermOrMissing(err error) bool {
	return err == syscall.ENOENT || err == syscall.EACCES || err == syscall.EPERM || err == syscall.ENOTDIR || os.IsPermission(err) || os.IsNotExist(err)
}
