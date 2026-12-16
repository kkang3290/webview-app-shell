// 仅在下载串行队列中使用。系统唤醒回调和 URLSession 事件可能先后到达。
final class DownloadEvents {
    private var finished = false
    private var completion: (() -> Void)?

    func register(_ handler: @escaping () -> Void) {
        completion = handler
        deliver()
    }

    func finish() {
        finished = true
        deliver()
    }

    private func deliver() {
        guard finished, let handler = completion else { return }
        completion = nil
        finished = false
        handler()
    }
}

enum DownloadPolicy {
    // URLSession 提供合并后的临时文件。206 的 Content-Length 只描述本次收到的字节。
    static func complete(status: Int, size: Int64, length: Int64, range: String?) -> Bool {
        if status == 200 { return length < 0 || size == length }
        guard status == 206, let range, range.hasPrefix("bytes ") else { return false }
        let parts = range.dropFirst(6).split(separator: "/", omittingEmptySubsequences: false)
        guard parts.count == 2, let total = Int64(parts[1]), total > 0, total == size else { return false }
        let bounds = parts[0].split(separator: "-", omittingEmptySubsequences: false)
        guard bounds.count == 2, let start = Int64(bounds[0]), let end = Int64(bounds[1]),
              start >= 0, start <= end, end == total - 1 else { return false }
        return length < 0 || length == total - start
    }
}
