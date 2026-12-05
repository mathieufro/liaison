// SPDX-License-Identifier: FSL-1.1-ALv2
/**
 * Size caps for files stored on a ticket, shared by every path that stores one
 * without emailing it: a relay's staged upload onto a new ticket
 * (`tickets/attachments/uploads`) and an internal note's attachments
 * (`addNote`). Neither leaves Liaison, so they follow one storage policy
 * rather than an email provider's limit. A reply's files are emailed and keep
 * their own, lower caps (`tools.ts`).
 */

/** One file stored on a ticket. A relay (a partner hub, whose support form takes
 *  files up to 50 MiB) must be able to hand over every file it accepted. */
export const TICKET_STORED_FILE_MAX_BYTES = 100 * 1024 * 1024

/** All the files one ticket message stores. */
export const TICKET_STORED_FILES_TOTAL_MAX_BYTES = 250 * 1024 * 1024
