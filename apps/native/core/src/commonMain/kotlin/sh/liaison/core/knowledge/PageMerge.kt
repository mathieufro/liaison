// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.knowledge

/** A page's title and body, as the editor holds them or as the server stored them. */
data class PageText(val title: String, val body: String)

/**
 * The three-way merge of a page (web `knowledge/merge.ts`, ported line for line): when
 * someone saved the page while this person was writing, edits to different blocks (lines,
 * a fenced code block as one) are both kept; edits to the same block, or a title changed on
 * both sides, are a conflict (null) and the person chooses.
 */
object PageMerge {
    private const val MAX_CELLS = 16_000_000L

    private data class Hunk(val mine: Boolean, val start: Int, var end: Int, val blocks: MutableList<String>)

    /** The body split into lines, a fenced code block kept as one block. */
    fun blocksOf(body: String): List<String> {
        val out = ArrayList<String>()
        var fenceMarker: String? = null
        var fence = ArrayList<String>()
        for (line in body.split("\n")) {
            val marker = fenceMarker
            if (marker != null) {
                fence.add(line)
                if (line.trimStart().startsWith(marker)) {
                    out.add(fence.joinToString("\n"))
                    fenceMarker = null
                }
                continue
            }
            val open = FENCE.find(line)
            if (open != null) {
                fenceMarker = open.groupValues[1]
                fence = arrayListOf(line)
                continue
            }
            out.add(line)
        }
        if (fenceMarker != null) out.add(fence.joinToString("\n"))
        return out
    }

    private fun hunksOf(base: List<String>, next: List<String>, mine: Boolean): List<Hunk>? {
        var pre = 0
        while (pre < base.size && pre < next.size && base[pre] == next[pre]) pre++
        var suf = 0
        while (suf < base.size - pre && suf < next.size - pre && base[base.size - 1 - suf] == next[next.size - 1 - suf]) suf++
        val a = base.subList(pre, base.size - suf)
        val b = next.subList(pre, next.size - suf)
        if (a.isEmpty() && b.isEmpty()) return emptyList()
        if ((a.size + 1).toLong() * (b.size + 1) > MAX_CELLS) return null
        val w = b.size + 1
        val lcs = IntArray((a.size + 1) * w)
        for (i in a.size - 1 downTo 0) {
            for (j in b.size - 1 downTo 0) {
                lcs[i * w + j] = if (a[i] == b[j]) lcs[(i + 1) * w + j + 1] + 1 else maxOf(lcs[(i + 1) * w + j], lcs[i * w + j + 1])
            }
        }
        val hunks = ArrayList<Hunk>()
        var i = 0
        var j = 0
        var open: Hunk? = null
        fun close() {
            open?.let { hunks.add(it) }
            open = null
        }
        while (i < a.size || j < b.size) {
            if (i < a.size && j < b.size && a[i] == b[j]) {
                close()
                i++
                j++
            } else if (j < b.size && (i >= a.size || lcs[i * w + j + 1] >= lcs[(i + 1) * w + j])) {
                val h = open ?: Hunk(mine, pre + i, pre + i, ArrayList()).also { open = it }
                h.blocks.add(b[j])
                j++
            } else {
                val h = open ?: Hunk(mine, pre + i, pre + i, ArrayList()).also { open = it }
                h.end = pre + i + 1
                i++
            }
        }
        close()
        return hunks
    }

    private fun clash(x: Hunk, y: Hunk): Boolean {
        val xIns = x.start == x.end
        val yIns = y.start == y.end
        if (xIns && yIns) return x.start == y.start
        if (xIns) return y.start < x.start && x.start < y.end
        if (yIns) return x.start < y.start && y.start < x.end
        return x.start < y.end && y.start < x.end
    }

    private fun sideText(base: List<String>, hunks: List<Hunk>, start: Int, end: Int): List<String> {
        val out = ArrayList<String>()
        var at = start
        for (h in hunks) {
            out.addAll(base.subList(at, h.start))
            out.addAll(h.blocks)
            at = h.end
        }
        out.addAll(base.subList(at, end))
        return out
    }

    /** [base] edited into [mine] here and into [theirs] elsewhere: both, or null when they touch the same block. */
    fun mergeBodies(base: String, mine: String, theirs: String): String? {
        if (mine == theirs) return mine
        if (mine == base) return theirs
        if (theirs == base) return mine
        val b = blocksOf(base)
        val m = hunksOf(b, blocksOf(mine), true) ?: return null
        val t = hunksOf(b, blocksOf(theirs), false) ?: return null
        val all = (t + m).sortedWith(compareBy<Hunk> { it.start }.thenBy { it.end })
        val out = ArrayList<String>()
        var at = 0
        var k = 0
        while (k < all.size) {
            val group = arrayListOf(all[k])
            var start = all[k].start
            var end = all[k].end
            k++
            while (k < all.size && group.any { clash(it, all[k]) }) {
                start = minOf(start, all[k].start)
                end = maxOf(end, all[k].end)
                group.add(all[k])
                k++
            }
            out.addAll(b.subList(at, start))
            at = end
            val mineHunks = group.filter { it.mine }
            val theirHunks = group.filter { !it.mine }
            if (mineHunks.isEmpty() || theirHunks.isEmpty()) {
                out.addAll(sideText(b, group, start, end))
                continue
            }
            val mineText = sideText(b, mineHunks, start, end)
            val theirText = sideText(b, theirHunks, start, end)
            if (mineText == theirText) {
                out.addAll(mineText)
                continue
            }
            if (start == end && group.all { it.start == it.end }) {
                out.addAll(theirText)
                out.addAll(mineText)
                continue
            }
            return null
        }
        out.addAll(b.subList(at, b.size))
        return out.joinToString("\n")
    }

    fun mergeTitles(base: String, mine: String, theirs: String): String? = when {
        mine == theirs || mine == base -> theirs
        theirs == base -> mine
        else -> null
    }

    fun mergeTexts(base: PageText, mine: PageText, theirs: PageText): PageText? {
        val title = mergeTitles(base.title, mine.title, theirs.title) ?: return null
        val body = mergeBodies(base.body, mine.body, theirs.body) ?: return null
        return PageText(title, body)
    }

    private val FENCE = Regex("^\\s*(`{3,}|~{3,})")
}
