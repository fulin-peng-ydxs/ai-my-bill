"""Stage independent, byte-identical APFS files. Only the JS index owner may publish them."""
import ctypes
import hashlib
import json
import os
import stat
import subprocess
import sys


def digest(file):
    with open(file, 'rb') as stream:
        return hashlib.sha256(stream.read()).hexdigest()


def stage(files, directory):
    libc = ctypes.CDLL(None, use_errno=True)
    # Don't propagate extended metadata from a different report (ACLs, tags, etc.).
    def ordinary(file):
        buf = ctypes.create_string_buffer(4096)
        length = libc.listxattr(os.fsencode(file), buf, len(buf), 1)
        return length >= 0 and buf.raw[:length] in (b'', b'com.apple.provenance\0')

    sources = {}
    changes = []
    sizes = set()
    candidates = []
    for index, file in enumerate(files):
        info = os.lstat(file)
        if not stat.S_ISREG(info.st_mode) or os.path.realpath(file) != file:
            raise ValueError('报告路径不是普通文件')
        if (info.st_nlink != 1 or info.st_uid != os.getuid() or info.st_flags & ~stat.UF_COMPRESSED
                or info.st_size > 16 * 1024 * 1024 or not ordinary(file)):
            continue
        if not info.st_flags & stat.UF_COMPRESSED:
            sizes.add(info.st_size)
        candidates.append((index, file, info))

    # Reuse previously compressed files first. A clone has its own inode and writes
    # never propagate to the other run. No repository-wide blob store or hard links.
    clones = 0
    compressed = 0
    for index, file, info in sorted(candidates, key=lambda row: not row[2].st_flags & stat.UF_COMPRESSED):
        if info.st_size not in sizes:
            continue
        checksum = digest(file)
        key = (checksum, info.st_uid, info.st_gid)
        if info.st_flags & stat.UF_COMPRESSED:
            sources.setdefault(key, file)
            continue
        target = os.path.join(directory, str(index))
        if key in sources:
            if libc.clonefile(os.fsencode(sources[key]), os.fsencode(target), 1):
                raise OSError(ctypes.get_errno(), 'APFS clonefile')
            clones += 1
        else:
            if info.st_size < 16384:
                continue
            subprocess.run(['/usr/bin/ditto', '--noclone', '--hfsCompression', file, target],
                           check=True, timeout=15)
            new = os.lstat(target)
            if not new.st_flags & stat.UF_COMPRESSED or new.st_blocks >= info.st_blocks:
                os.unlink(target)
                continue
            compressed += 1
            sources[key] = target
        os.chmod(target, stat.S_IMODE(info.st_mode))
        os.utime(target, ns=(info.st_atime_ns, info.st_mtime_ns))
        new = os.lstat(target)
        if (new.st_ino == info.st_ino or new.st_nlink != 1 or new.st_mode != info.st_mode
                or new.st_uid != info.st_uid or new.st_gid != info.st_gid
                or new.st_mtime_ns != info.st_mtime_ns or digest(target) != checksum):
            raise ValueError('暂存报告身份、时间或摘要不符')
        changes.append(dict(index=index, hash=checksum, ino=new.st_ino))
    return dict(compressed=compressed, clones=clones, changes=changes)


if __name__ == '__main__':
    print(json.dumps(stage(json.load(sys.stdin), sys.argv[1])))
