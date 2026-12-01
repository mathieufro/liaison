// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.shared

import sh.liaison.core.files.StagedFile
import sh.liaison.core.files.StagedState
import sh.liaison.core.files.StagedUploadsState
import sh.liaison.core.files.UploadRefusal
import sh.liaison.core.sharing.OrgAccess
import sh.liaison.core.sharing.RoleShare
import sh.liaison.core.sharing.ShareDraft
import sh.liaison.core.sharing.ShareMember
import sh.liaison.core.sharing.ShareRole
import sh.liaison.core.sharing.ShareRoleTarget
import sh.liaison.core.sharing.ShareState
import sh.liaison.core.sharing.UserShare

/** Realistic shapes for the shared components' tests (the server's field names and sizes). */
object SharedFixtures {
    const val PAGE = "0b9a3c5e-1d2f-4a6b-8c7d-9e0f1a2b3c4d"
    const val USER = "kernel:user:6f1c2a90-3b1d-4c2e-9f00-1a2b3c4d5e6f"

    val FILES = listOf(
        AttachmentItem("f1", "Returns-policy-2026.pdf", "application/pdf", 482_311.0),
        AttachmentItem("f2", "Carrier rates.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", 38_204.0),
        AttachmentItem("f3", "Damaged parcel.jpg", "image/jpeg", 1_204_877.0),
        AttachmentItem("f4", "label.zip", "application/zip", 9_120.0),
    )

    val STAGED = StagedUploadsState(
        files = listOf(
            StagedFile("staged-1", "Invoice-4412.pdf", "application/pdf", 210_000, StagedState.UPLOADING, progress = 0.4),
            StagedFile("staged-2", "Photo of the box.jpg", "image/jpeg", 2_400_000, StagedState.UPLOADED, progress = 1.0, fileId = "f9"),
            StagedFile("staged-3", "Scan.tiff", "image/tiff", 80_000_000, StagedState.FAILED, refusal = UploadRefusal.TooLarge("25")),
            StagedFile("staged-4", "Notes.txt", "text/plain", 1_200, StagedState.FAILED, refusal = UploadRefusal.StorageDown),
        ),
        sendQueued = true,
    )

    val MEMBERS = listOf(
        ShareMember("u1", "Amina Cherif", "amina@resonantaudiolabs.example"),
        ShareMember("u2", "Lucas Pereira", "lucas@resonantaudiolabs.example"),
        ShareMember("u3", "Tobias Braun", "tobias@resonantaudiolabs.example"),
        ShareMember("me", "Elodie Vasseur", "admin@test.com"),
    )

    val ROLES = listOf(ShareRoleTarget("r1", "Support", 4), ShareRoleTarget("r2", "Sales", 1))

    val SHARING = ShareState(
        orgAccess = OrgAccess.VIEWER,
        variant = null,
        users = listOf(UserShare("u1", ShareRole.EDITOR), UserShare("u2", ShareRole.VIEWER)),
        roles = listOf(RoleShare("r1", ShareRole.VIEWER)),
        canManage = true,
    )

    fun sheet(canManage: Boolean = true) = ShareSheetState(
        loading = false,
        draft = ShareDraft(SHARING.copy(canManage = canManage, ownerName = if (canManage) null else "Margot Dufour")),
        members = MEMBERS,
        roles = ROLES,
    )

    val BODY = """
        # Return policy

        Customers may return an item within **30 days** of delivery. Ask @[Amina Cherif]($USER) first, see [](knowledge:document:$PAGE).

        - [ ] Check the parcel
        - [x] Refund the order
        1. First step
           - inner note

        > [!NOTE]
        > Damaged goods go to the carrier claim.

        | Plan | Days |
        | --- | --- |
        | Base | 30 |

        ```
        claim --carrier dhl
        ```

        <details>raw</details>
    """.trimIndent()
}
