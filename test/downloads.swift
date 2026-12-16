@main
enum DownloadChecks {
    static func main() {
        let events = DownloadEvents()
        var completed = 0
        events.register { completed += 1 }
        precondition(completed == 0)
        events.finish()
        precondition(completed == 1)
        events.finish()
        events.register { completed += 1 }
        precondition(completed == 2)
        events.register { completed += 1 }
        precondition(completed == 2)
        events.finish()
        precondition(completed == 3)

        precondition(DownloadPolicy.complete(status: 200, size: 6, length: 6, range: nil))
        precondition(!DownloadPolicy.complete(status: 200, size: 5, length: 6, range: nil))
        precondition(!DownloadPolicy.complete(status: 404, size: 6, length: 6, range: nil))
        precondition(DownloadPolicy.complete(status: 206, size: 9000000000, length: 6000000000,
                                              range: "bytes 3000000000-8999999999/9000000000"))
        for bad in ["junk/6", "bytes 3-4/6", "bytes 4-5/6", "bytes 3-5/7", "bytes 3-5/*"] {
            precondition(!DownloadPolicy.complete(status: 206, size: 6, length: 3, range: bad))
        }
    }
}
