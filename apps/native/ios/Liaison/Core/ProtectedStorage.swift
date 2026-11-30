// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation

/// Files the app keeps that hold people's data (the SQLite cache: thread titles and previews,
/// attention summaries, people's emails) stay on this device: out of iCloud and computer
/// backups, and readable only after the first unlock. The Keychain items are already
/// `ThisDeviceOnly`; Android excludes the same cache from backup and device transfer.
enum ProtectedStorage {
    /// The directory NativeSqliteDriver (SQLiter's default base path) puts databases in.
    static func databaseDirectory(_ fileManager: FileManager = .default) -> URL? {
        fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first?
            .appendingPathComponent("databases", isDirectory: true)
    }

    /// Creates `directory` if needed and marks it, and every file already in it (the
    /// database and its -wal/-shm journals), excluded from backup, protected until the first
    /// unlock. Excluding the directory also covers the files written into it later.
    @discardableResult
    static func protect(directory: URL, _ fileManager: FileManager = .default) -> Bool {
        let protection: [FileAttributeKey: Any] = [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]
        do {
            try fileManager.createDirectory(at: directory, withIntermediateDirectories: true, attributes: protection)
            var urls = [directory]
            urls += (try? fileManager.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? []
            for url in urls {
                try? fileManager.setAttributes(protection, ofItemAtPath: url.path)
                var values = URLResourceValues()
                values.isExcludedFromBackup = true
                var marked = url
                try marked.setResourceValues(values)
            }
            return true
        } catch {
            return false
        }
    }

    /// Whether `url` is marked excluded from backup (tests).
    static func isExcludedFromBackup(_ url: URL) -> Bool {
        (try? url.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup) == true
    }
}
