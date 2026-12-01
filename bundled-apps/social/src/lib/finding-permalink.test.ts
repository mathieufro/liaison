// SPDX-License-Identifier: FSL-1.1-ALv2
//
// "Open at source" for findings stored without a permalink (webhook-fed
// comments): the link per platform, built from the row alone or its post.

import { describe, expect, test } from "bun:test"
import { facebookAdapter } from "../adapters/facebook"
import { instagramParseWebhook } from "../adapters/instagram"
import { findingPermalink, httpsLink, needsParentPermalink } from "./finding-permalink"

describe("findingPermalink", () => {
  test("keeps a stored permalink", () => {
    const row = {
      platform: "youtube",
      external_id: "c1",
      permalink: "https://www.youtube.com/watch?v=v1&lc=c1",
    }
    expect(findingPermalink(row)).toBe("https://www.youtube.com/watch?v=v1&lc=c1")
  })

  test("Facebook: builds the comment URL from the post id and the comment id", () => {
    const row = {
      platform: "facebook",
      external_id: "222_333",
      parent_external_id: "111_222",
      relation: "comment_on_our_content",
      permalink: null,
    }
    expect(findingPermalink(row)).toBe("https://www.facebook.com/111/posts/222?comment_id=333")
    expect(needsParentPermalink(row)).toBe(false)
  })

  test("Facebook: a post finding links to the post", () => {
    expect(
      findingPermalink({ platform: "facebook", external_id: "111_222", relation: "mention" }),
    ).toBe("https://www.facebook.com/111/posts/222")
  })

  test("Instagram: a comment links to its post, kept or watched", () => {
    const row = {
      platform: "instagram",
      external_id: "1789",
      parent_external_id: "1790",
      relation: "comment_on_our_content",
      permalink: null,
    }
    expect(needsParentPermalink(row)).toBe(true)
    expect(findingPermalink(row)).toBeNull()
    expect(findingPermalink(row, "https://www.instagram.com/p/AbC123/")).toBe(
      "https://www.instagram.com/p/AbC123/",
    )
    expect(
      findingPermalink({ ...row, metadata: { postPermalink: "https://www.instagram.com/p/X/" } }),
    ).toBe("https://www.instagram.com/p/X/")
  })

  test("never returns anything but an https link", () => {
    expect(httpsLink("javascript:alert(1)")).toBeNull()
    expect(httpsLink("http://www.facebook.com/x")).toBeNull()
    expect(
      findingPermalink({ platform: "facebook", external_id: "abc", permalink: "/x" }),
    ).toBeNull()
    expect(findingPermalink({ platform: "instagram", external_id: "1" }, "ftp://x")).toBeNull()
  })
})

describe("webhook ingest builds the permalink", () => {
  test("a Facebook feed comment delivery gets the comment URL", () => {
    const { findings } = facebookAdapter.parseWebhook?.({
      entry: [
        {
          id: "111",
          time: 1764500000,
          changes: [
            {
              field: "feed",
              value: {
                item: "comment",
                verb: "add",
                comment_id: "222_333",
                post_id: "111_222",
                parent_id: "111_222",
                from: { id: "999", name: "Someone" },
                message: "Where can I buy it?",
                created_time: 1764500000,
                post: { permalink_url: "https://www.facebook.com/111/posts/pfbid0abc" },
              },
            },
          ],
        },
      ],
    }) ?? { findings: [] }
    expect(findings).toHaveLength(1)
    expect(findings[0]?.permalink).toBe("https://www.facebook.com/111/posts/222?comment_id=333")
    expect(findings[0]?.metadata?.postPermalink).toBe(
      "https://www.facebook.com/111/posts/pfbid0abc",
    )
  })

  test("a delivery's own permalink_url wins", () => {
    const { findings } = facebookAdapter.parseWebhook?.({
      entry: [
        {
          id: "111",
          changes: [
            {
              field: "feed",
              value: {
                comment_id: "222_333",
                post_id: "111_222",
                permalink_url: "https://www.facebook.com/111/posts/222/?comment_id=333&x=1",
              },
            },
          ],
        },
      ],
    }) ?? { findings: [] }
    expect(findings[0]?.permalink).toBe(
      "https://www.facebook.com/111/posts/222/?comment_id=333&x=1",
    )
  })

  test("an Instagram comment delivery has no link of its own: the read fills its post's", () => {
    const { findings } = instagramParseWebhook({
      entry: [
        {
          id: "17841",
          time: 1764500000,
          changes: [
            {
              field: "comments",
              value: { id: "1789", text: "Nice", from: { id: "5" }, media: { id: "1790" } },
            },
          ],
        },
      ],
    })
    expect(findings[0]?.permalink ?? null).toBeNull()
    expect(findings[0]?.parentExternalId).toBe("1790")
  })
})
