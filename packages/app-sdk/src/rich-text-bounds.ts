// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The bounds of a rich-text body (a document template's or an agreement's), shared by the host's
// layout and the apps that check a body before they store it. Pure constants: the sandbox
// bundle takes them without pulling any host code in.

/** Blocks one list of blocks lays out (a body, an annex, a repeat), and items one written list prints. */
export const RICH_TEXT_MAX_BLOCKS = 200
