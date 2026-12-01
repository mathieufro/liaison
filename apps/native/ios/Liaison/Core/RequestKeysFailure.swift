// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCore

extension RequestKeys {
    /// `failed` for a failure already mapped off the core's error: the key stays while the
    /// write may have run (no answer, a 5xx, 409 `idempotency_in_flight`).
    func failed(_ action: String, _ failure: CoreFailure) {
        let answer = failure.httpAnswer
        failedWith(action: action, status: Int32(answer.status), code: answer.code)
    }
}
