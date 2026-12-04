// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

extension Text {
    /// A string-catalog key built at run time ("calendar.attendeeStatus.\(status)").
    /// An interpolated LocalizedStringKey literal reads the interpolation as a format and
    /// looks up "calendar.attendeeStatus.%@", which no catalog has: the raw key showed
    /// under every attendee (P8 walk). The key goes in whole here.
    init(builtKey key: String) {
        self.init(LocalizedStringKey(key))
    }
}
