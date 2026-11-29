import SwiftUI
import UIKit

/// Where requests go: the app's server, called as whoever is signed in. An app on Convex with its own Swift client can
/// conform it as it is, since the shapes match; ConvexHTTPBackend calls Convex over HTTP for one that has none.
@MainActor public protocol FeedbackBackend: AnyObject {
  /// Whether someone is signed in; no one sees change requests until they are, and only those the server allows.
  var signedIn: Bool { get }
  func query<T: Decodable>(_ path: String, _ args: some Encodable) async throws -> T
  func mutation<T: Decodable>(_ path: String, _ args: some Encodable) async throws -> T
}

/// Convex's HTTP API, as the user `token` gives the auth token for; nil when no one is signed in.
@MainActor public final class ConvexHTTPBackend: FeedbackBackend {
  private let url: URL
  private let token: @MainActor () -> String?
  public init(url: URL, token: @escaping @MainActor () -> String?) {
    self.url = url
    self.token = token
  }
  public var signedIn: Bool { token() != nil }
  public func query<T: Decodable>(_ path: String, _ args: some Encodable) async throws -> T { try await call("query", path, args) }
  public func mutation<T: Decodable>(_ path: String, _ args: some Encodable) async throws -> T { try await call("mutation", path, args) }

  private struct Body<Args: Encodable>: Encodable { var path: String; var args: Args; var format = "json" }
  private struct Reply<Value: Decodable>: Decodable { var value: Value }
  private struct Failure: Decodable { var status: String; var errorMessage: String?; var errorData: String? }
  private func call<T: Decodable>(_ kind: String, _ path: String, _ args: some Encodable) async throws -> T {
    var request = URLRequest(url: url.appending(path: "api/\(kind)"))
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    if let token = token() { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
    request.httpBody = try JSONEncoder().encode(Body(path: path, args: args))
    let (data, _) = try await URLSession.shared.data(for: request)
    if let failure = try? JSONDecoder().decode(Failure.self, from: data), failure.status != "success" {
      throw FeedbackError(message: failure.errorData ?? failure.errorMessage ?? "The server had a problem. Try again.")
    }
    return try JSONDecoder().decode(Reply<T>.self, from: data).value
  }
}

/// How the editor and the list look: the app's own colors. The defaults are warm neutrals with a deep red accent.
public struct FeedbackStyle: Sendable {
  public var ink: Color
  public var muted: Color
  /// Fields and chips.
  public var surface: Color
  /// Behind the screenshot in the editor.
  public var wash: Color
  /// Behind the list.
  public var paper: Color
  public var line: Color
  /// The send button, and the tint.
  public var accent: Color
  public var danger: Color
  /// Done, and replied.
  public var success: Color
  /// Working, and building.
  public var working: Color
  /// Waiting, and closed.
  public var idle: Color

  public init(
    ink: Color = Color(red: 0.188, green: 0.184, blue: 0.161), muted: Color = Color(red: 0.467, green: 0.455, blue: 0.412),
    surface: Color = Color(red: 1, green: 0.996, blue: 0.980), wash: Color = Color(red: 0.945, green: 0.933, blue: 0.902),
    paper: Color = Color(red: 0.988, green: 0.984, blue: 0.973), line: Color = Color(red: 0.910, green: 0.898, blue: 0.867),
    accent: Color = Color(red: 0.271, green: 0.157, blue: 0.18), danger: Color = Color(red: 0.639, green: 0.227, blue: 0.173),
    success: Color = Color(red: 0.412, green: 0.439, blue: 0.306), working: Color = Color(red: 0.83, green: 0.22, blue: 0.12),
    idle: Color = Color(red: 0.643, green: 0.631, blue: 0.588)
  ) {
    (self.ink, self.muted, self.surface, self.wash, self.paper, self.line) = (ink, muted, surface, wash, paper, line)
    (self.accent, self.danger, self.success, self.working, self.idle) = (accent, danger, success, working, idle)
  }

  /// How things settle into place.
  static let settle = Animation.spring(response: 0.35, dampingFraction: 0.82)
  static let press = Animation.spring(response: 0.22, dampingFraction: 0.7)
  /// No movement for those who turned it down.
  @MainActor static func motion(_ animation: Animation) -> Animation? {
    UIAccessibility.isReduceMotionEnabled ? nil : animation
  }
}

/// What a button does as it's pressed: shrinks a little and dims.
struct PressStyle: ButtonStyle {
  var scale: CGFloat = 0.97
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .scaleEffect(configuration.isPressed ? scale : 1)
      .opacity(configuration.isPressed ? 0.85 : 1)
      .animation(FeedbackStyle.motion(FeedbackStyle.press), value: configuration.isPressed)
  }
}

public struct FeedbackError: LocalizedError, Sendable {
  public var message: String
  public init(message: String) { self.message = message }
  public var errorDescription: String? { message }
}

/// No arguments.
struct NoArgs: Encodable, Sendable {}
/// A result that's never read, whatever it is.
struct Ignored: Decodable, Sendable {
  init() {}
  init(from decoder: Decoder) throws {}
}
