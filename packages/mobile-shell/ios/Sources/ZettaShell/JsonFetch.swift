import Foundation

/// How the launcher asks an address who it is (`/api/meta`): one GET over https with no cookies, no redirects, eight seconds and at
/// most 64 KB of answer. It is not a general way to call the network from a page.
enum JsonFetch {
    struct Answer {
        let status: Int
        let body: String
    }

    private final class NoRedirects: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }

    private static let limit = 64 * 1024

    static func get(_ url: URL, done: @escaping (Result<Answer, Error>) -> Void) {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.urlCache = nil
        config.timeoutIntervalForRequest = 8
        config.timeoutIntervalForResource = 8
        let session = URLSession(configuration: config, delegate: NoRedirects(), delegateQueue: nil)
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        session.dataTask(with: request) { data, response, error in
            defer { session.finishTasksAndInvalidate() }
            guard let http = response as? HTTPURLResponse, let data, error == nil else {
                return done(.failure(error ?? URLError(.badServerResponse)))
            }
            guard data.count <= limit, let body = String(data: data, encoding: .utf8) else {
                return done(.success(Answer(status: 502, body: "")))
            }
            done(.success(Answer(status: http.statusCode, body: body)))
        }.resume()
    }
}
