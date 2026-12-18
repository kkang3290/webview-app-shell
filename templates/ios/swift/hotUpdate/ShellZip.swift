import Compression
import Foundation

/// 只为解热更新包写的最小 zip 读取器：按中央目录逐个条目解出，支持「存储」与 DEFLATE 两种方式。
/// 不支持 zip64、加密、分卷、符号链接——appshell 打的热更新包用不到；遇到就报错，不猜。
enum ShellZip {
    enum Failure: Error { case malformed(String), unsupported(String), unsafePath(String) }

    private static let maxEntries = 4096
    private static let maxEntryBytes = 100 * 1024 * 1024
    private static let maxTotalBytes = 150 * 1024 * 1024

    static func extract(_ archive: URL, to directory: URL) throws {
        let data = try Data(contentsOf: archive, options: .mappedIfSafe)
        let end = try self.endOfCentralDirectory(in: data)
        let count = Int(self.u16(data, end + 10))
        let directorySize = Int(self.u32(data, end + 12))
        var offset = Int(self.u32(data, end + 16))
        if count == 0xFFFF || directorySize == 0xFFFF_FFFF || offset == 0xFFFF_FFFF { throw Failure.unsupported("zip64") }
        guard count <= self.maxEntries, offset + directorySize <= data.count else { throw Failure.malformed("central directory") }
        let root = directory.standardizedFileURL.path + "/"
        var total = 0
        for _ in 0 ..< count {
            guard offset + 46 <= data.count, self.u32(data, offset) == 0x0201_4B50 else { throw Failure.malformed("central header") }
            let versionMadeBy = self.u16(data, offset + 4)
            let flags = self.u16(data, offset + 8)
            let method = self.u16(data, offset + 10)
            let compressedSize = Int(self.u32(data, offset + 20))
            let size = Int(self.u32(data, offset + 24))
            let nameLength = Int(self.u16(data, offset + 28))
            let extraLength = Int(self.u16(data, offset + 30))
            let commentLength = Int(self.u16(data, offset + 32))
            let externalAttributes = self.u32(data, offset + 38)
            let local = Int(self.u32(data, offset + 42))
            guard offset + 46 + nameLength <= data.count,
                  let name = String(data: data.subdata(in: offset + 46 ..< offset + 46 + nameLength), encoding: .utf8)
            else { throw Failure.malformed("entry name") }
            offset += 46 + nameLength + extraLength + commentLength
            if flags & 0x1 != 0 { throw Failure.unsupported("encrypted entry") }
            if compressedSize == 0xFFFF_FFFF || size == 0xFFFF_FFFF || local == 0xFFFF_FFFF { throw Failure.unsupported("zip64") }
            if (versionMadeBy >> 8) == 3, ((externalAttributes >> 16) & 0o170000) == 0o120000 {
                throw Failure.unsafePath("symlink: \(name)")
            }

            // zip-slip：条目名里的 ../、绝对路径、反斜杠都可能把文件写出目标目录
            let parts = name.split(separator: "/", omittingEmptySubsequences: true)
            guard !name.hasPrefix("/"), !name.contains("\\"), !parts.contains(".."), !parts.isEmpty else { throw Failure.unsafePath(name) }
            let target = directory.standardizedFileURL.appendingPathComponent(parts.joined(separator: "/")).standardizedFileURL
            guard target.path.hasPrefix(root) else { throw Failure.unsafePath(name) }
            if name.hasSuffix("/") {
                try FileManager.default.createDirectory(at: target, withIntermediateDirectories: true)
                continue
            }
            let remaining = self.maxTotalBytes - total
            guard size <= self.maxEntryBytes, size <= remaining else { throw Failure.unsupported("archive too large") }

            guard local + 30 <= data.count, self.u32(data, local) == 0x0403_4B50 else { throw Failure.malformed("local header") }
            let start = local + 30 + Int(self.u16(data, local + 26)) + Int(self.u16(data, local + 28))
            guard start + compressedSize <= data.count else { throw Failure.malformed("entry data") }
            try FileManager.default.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
            let entryLimit = min(self.maxEntryBytes, remaining)
            let written: Int
            switch method {
            case 0:
                guard compressedSize == size else { throw Failure.malformed("size mismatch: \(name)") }
                try data.subdata(in: start ..< start + compressedSize).write(to: target)
                written = compressedSize
            case 8:
                written = try self.extractDeflate(data, range: start ..< start + compressedSize,
                                                  expectedSize: size, maxBytes: entryLimit, to: target)
            default:
                throw Failure.unsupported("compression method \(method)")
            }
            guard written == size else { throw Failure.malformed("size mismatch: \(name)") }
            total += written
            guard total <= self.maxTotalBytes else { throw Failure.unsupported("archive too large") }
        }
    }

    /// 流式解压 DEFLATE 到文件：按 64 KiB 分块写入，实时守住单条目和总字节上限，不把整包解压进内存。
    private static func extractDeflate(_ archive: Data, range: Range<Int>, expectedSize: Int, maxBytes: Int, to target: URL) throws -> Int {
        FileManager.default.createFile(atPath: target.path, contents: nil)
        let handle = try FileHandle(forWritingTo: target)
        defer { try? handle.close() }
        if expectedSize == 0 && range.isEmpty { return 0 }

        let streamPtr = UnsafeMutablePointer<compression_stream>.allocate(capacity: 1)
        defer { streamPtr.deallocate() }
        guard compression_stream_init(streamPtr, COMPRESSION_STREAM_DECODE, COMPRESSION_ZLIB) != COMPRESSION_STATUS_ERROR else {
            throw Failure.malformed("deflate init failed")
        }
        defer { compression_stream_destroy(streamPtr) }

        let chunkSize = 64 * 1024
        let dstBuffer = UnsafeMutablePointer<UInt8>.allocate(capacity: chunkSize)
        defer { dstBuffer.deallocate() }

        var written = 0
        try archive.withUnsafeBytes { rawBuffer in
            let base = rawBuffer.bindMemory(to: UInt8.self)
            guard let ptr = base.baseAddress else { throw Failure.malformed("empty archive") }
            streamPtr.pointee.src_ptr = ptr.advanced(by: range.lowerBound)
            streamPtr.pointee.src_size = range.count
            while true {
                streamPtr.pointee.dst_ptr = dstBuffer
                streamPtr.pointee.dst_size = chunkSize
                let status = compression_stream_process(streamPtr, Int32(COMPRESSION_STREAM_FINALIZE.rawValue))
                let produced = chunkSize - streamPtr.pointee.dst_size
                if produced > 0 {
                    written += produced
                    if written > expectedSize || written > maxBytes {
                        throw Failure.unsupported("archive too large")
                    }
                    try handle.write(contentsOf: Data(bytesNoCopy: dstBuffer, count: produced, deallocator: .none))
                }
                if status == COMPRESSION_STATUS_END {
                    break
                }
                if status == COMPRESSION_STATUS_ERROR {
                    throw Failure.malformed("deflate stream corrupt")
                }
                if produced == 0 && streamPtr.pointee.src_size == 0 {
                    throw Failure.malformed("truncated deflate stream")
                }
            }
        }
        return written
    }

    private static func endOfCentralDirectory(in data: Data) throws -> Int {
        guard data.count >= 22 else { throw Failure.malformed("too small") }
        var index = data.count - 22
        let lowest = max(0, data.count - 22 - 0xFFFF)
        while index >= lowest {
            if self.u32(data, index) == 0x0605_4B50 { return index }
            index -= 1
        }
        throw Failure.malformed("end of central directory not found")
    }

    private static func u16(_ data: Data, _ offset: Int) -> UInt16 {
        UInt16(data[data.startIndex + offset]) | UInt16(data[data.startIndex + offset + 1]) << 8
    }

    private static func u32(_ data: Data, _ offset: Int) -> UInt32 {
        UInt32(self.u16(data, offset)) | UInt32(self.u16(data, offset + 2)) << 16
    }
}
