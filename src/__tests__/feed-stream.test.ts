import { describe, expect, test } from "bun:test";
import { fetchAndParseFeed } from "../lib/feed-fetcher.ts";
import { parseFeed } from "../lib/feed-parser.ts";
import { createXmlBlockScanner, detectXmlStreamFormat } from "../lib/feed-stream.ts";
import { MAX_FEED_BYTES, MAX_ITEMS_PER_FETCH } from "../lib/types.ts";

const NOW_ISO = "2026-12-28T10:00:00.000Z";
const ENCODER = new TextEncoder();

function createCountingStream(
  chunks: readonly string[],
  onPullBytes?: (n: number) => void,
  onCancel?: () => void,
): ReadableStream<Uint8Array> {
  let idx = 0;
  return new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (idx >= chunks.length) {
          controller.close();
          return;
        }
        const bytes = ENCODER.encode(chunks[idx]!);
        idx += 1;
        onPullBytes?.(bytes.byteLength);
        controller.enqueue(bytes);
      },
      cancel() {
        onCancel?.();
      },
    },
    { highWaterMark: 0 },
  );
}

function createHugeRssStream(
  targetBytes: number,
  itemPayloadBytes: number,
  stats: { bytesPulled: number; cancelled: boolean },
): ReadableStream<Uint8Array> {
  const header = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Huge RSS</title>`;
  const footer = `</channel></rss>`;
  const bodyPad = "Lorem ipsum dolor sit amet "
    .repeat(Math.ceil(itemPayloadBytes / 27))
    .slice(0, itemPayloadBytes);
  let sentHeader = false;
  let sentBytes = 0;
  let itemIndex = 0;
  let sentFooter = false;

  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (!sentHeader) {
        sentHeader = true;
        const chunk = ENCODER.encode(header);
        sentBytes += chunk.byteLength;
        stats.bytesPulled += chunk.byteLength;
        controller.enqueue(chunk);
        return;
      }
      if (sentBytes < targetBytes) {
        const day = 28 - (itemIndex % 25);
        const xml = `<item><guid>huge-${itemIndex}</guid><title>Huge Post ${itemIndex}</title><link>https://huge.example/p/${itemIndex}</link><description><![CDATA[<p>${bodyPad}</p>]]></description><pubDate>${String(day).padStart(2, "0")} Dec 2026 08:00:00 GMT</pubDate></item>`;
        itemIndex += 1;
        const chunk = ENCODER.encode(xml);
        sentBytes += chunk.byteLength;
        stats.bytesPulled += chunk.byteLength;
        controller.enqueue(chunk);
        return;
      }
      if (!sentFooter) {
        sentFooter = true;
        const chunk = ENCODER.encode(footer);
        stats.bytesPulled += chunk.byteLength;
        controller.enqueue(chunk);
        controller.close();
      }
    },
    cancel() {
      stats.cancelled = true;
    },
  });
}

describe("detectXmlStreamFormat", () => {
  test("distinguishes RSS, Atom, JSON Feed, and non-XML payloads", () => {
    expect(detectXmlStreamFormat(`<?xml version="1.0"?><rss version="2.0"><channel>`)).toBe("rss");
    expect(detectXmlStreamFormat(`\uFEFF  <rdf:RDF xmlns="http://purl.org/rss/1.0/">`)).toBe("rss");
    expect(
      detectXmlStreamFormat(`<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">`),
    ).toBe("atom");
    expect(detectXmlStreamFormat(`  <entry><title>Hi</title></entry>`)).toBe("atom");
    expect(detectXmlStreamFormat(`  <item><title>Hi</title></item>`)).toBe("rss");
    expect(
      detectXmlStreamFormat(`{"version":"https://jsonfeed.org/version/1.1","items":[]}`),
    ).toBeNull();
    expect(detectXmlStreamFormat(`<html><body>Not a feed</body></html>`)).toBeNull();
    expect(detectXmlStreamFormat("   ")).toBeNull();
  });
});

describe("streaming XML block scanner", () => {
  test("streams valid items accurately when split into 1, 3, and 7-byte chunks including UTF-8 CJK", () => {
    const rss = `<?xml version="1.0" encoding="UTF-8"?>
      <rss version="2.0"><channel><title>中文博客</title>
        <!-- <item><title>Ignored Commented Item</title><link>https://x.example/bad</link></item> -->
        <items><ignored>nope</ignored></items>
        <item/>
        <item attr="a>b" empty="x" />
        <item data-x="1>2">
          <guid>zh-1</guid>
          <title><![CDATA[你好，世界 &amp; 朋友]]></title>
          <link>https://zh.example/1</link>
          <description><![CDATA[正文包含 </item> 字面量 与 <!-- 注释 -->]]></description>
          <pubDate>Tue, 28 Dec 2026 09:00:00 GMT</pubDate>
        </item  >
        <item>
          <guid>zh-2</guid>
          <title>第二篇</title>
          <link>https://zh.example/2</link>
          <description>x &lt; 5 且保留正常小于号</description>
          <pubDate>Mon, 27 Dec 2026 09:00:00 GMT</pubDate>
        </item>
      </channel></rss>`;

    const bytes = ENCODER.encode(rss);
    for (const chunkSize of [1, 3, 7]) {
      const decoder = new TextDecoder("utf-8", { fatal: false });
      const scanner = createXmlBlockScanner("item");
      const blocks: string[] = [];
      for (let i = 0; i < bytes.byteLength; i += chunkSize) {
        const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.byteLength));
        blocks.push(...scanner.push(decoder.decode(chunk, { stream: true })));
      }
      blocks.push(...scanner.push(decoder.decode()));
      expect(blocks).toHaveLength(2);
      expect(blocks[0]).toContain("</item>");
      expect(blocks[0]).toContain("你好，世界");
      expect(blocks[1]).toContain("第二篇");
      expect(blocks[1]).not.toContain("Ignored Commented Item");
    }

    const cleanParsed = parseFeed(
      `<rss version="2.0"><channel><item><guid>zh-2</guid><title>第二篇</title><link>https://zh.example/2</link><description>x &lt; 5 且保留正常小于号</description><pubDate>Mon, 27 Dec 2026 09:00:00 GMT</pubDate></item></channel></rss>`,
      "https://zh.example/rss.xml",
      NOW_ISO,
    );
    expect(cleanParsed.items[0]!.summary).toBe("x < 5 且保留正常小于号");
  });

  test("ignores lookalike tags, self-closing entries, and CDATA/comment close tags", () => {
    const atom = `<feed xmlns="http://www.w3.org/2005/Atom">
      <entryPoint>ignore</entryPoint>
      <entry xml:lang="en"/>
      <!-- <entry><id>c</id><link href="https://a.example/c"/></entry> -->
      <entry xml:lang="en">
        <id>real-1</id>
        <title>Real</title>
        <content><![CDATA[literal </entry> and ]] ]]> end]]></content>
        <!-- comment with </entry> inside -->
        <link href="https://a.example/real-1"/>
      </entry>
    </feed>`;

    const scanner = createXmlBlockScanner("entry");
    const blocks = scanner.push(atom);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toContain("<id>real-1</id>");
    expect(blocks[0]).toContain("literal </entry>");
  });
});

describe("fetchAndParseFeed streaming oversized feeds", () => {
  test("parses simulated 50 MB+ RSS 2.0 feed by stopping at 20 items and cancelling stream", async () => {
    const stats = { bytesPulled: 0, cancelled: false };
    const fiftyMb = 50 * 1024 * 1024;
    const t0 = performance.now();

    const parsed = await fetchAndParseFeed("https://huge.example/rss.xml", {
      nowIso: NOW_ISO,
      fetchImpl: async () =>
        new Response(createHugeRssStream(fiftyMb, 32 * 1024, stats), {
          status: 200,
          headers: {
            "content-type": "application/rss+xml; charset=utf-8",
            "content-length": String(fiftyMb),
          },
        }),
    });
    const elapsedMs = performance.now() - t0;

    expect(parsed.notModified).toBeUndefined();
    if (parsed.notModified) throw new Error("unexpected 304");
    expect(parsed.format).toBe("rss");
    expect(parsed.items).toHaveLength(MAX_ITEMS_PER_FETCH);
    expect(parsed.items[0]!.guid).toMatch(/^huge-\d+$/);
    expect(stats.cancelled).toBe(true);
    expect(stats.bytesPulled).toBeLessThan(2 * 1024 * 1024);
    expect(elapsedMs).toBeLessThan(200);
  });

  test("parses simulated 50 MB+ Atom feed and cancels stream early", async () => {
    const fiftyMb = 50 * 1024 * 1024;
    const stats = { bytesPulled: 0, cancelled: false };
    const pad = "Atom content body ".repeat(1800);
    let sentHeader = false;
    let sentBytes = 0;
    let entryIndex = 0;

    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (!sentHeader) {
          sentHeader = true;
          const chunk = ENCODER.encode(
            `<?xml version="1.0" encoding="utf-8"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Big Atom</title>`,
          );
          sentBytes += chunk.byteLength;
          stats.bytesPulled += chunk.byteLength;
          controller.enqueue(chunk);
          return;
        }
        if (sentBytes < fiftyMb) {
          const xml = `<entry xml:lang="en"><id>atom-${entryIndex}</id><title>Entry ${entryIndex}</title><link rel="alternate" href="/posts/${entryIndex}"/><summary>${pad}</summary><updated>2026-12-28T0${entryIndex % 9}:00:00Z</updated></entry>`;
          entryIndex += 1;
          const chunk = ENCODER.encode(xml);
          sentBytes += chunk.byteLength;
          stats.bytesPulled += chunk.byteLength;
          controller.enqueue(chunk);
          return;
        }
        controller.close();
      },
      cancel() {
        stats.cancelled = true;
      },
    });

    const parsed = await fetchAndParseFeed("https://atom.example/atom.xml", {
      nowIso: NOW_ISO,
      fetchImpl: async () =>
        new Response(stream, {
          status: 200,
          headers: {
            "content-type": "application/atom+xml",
            "content-length": String(fiftyMb),
          },
        }),
    });

    if (parsed.notModified) throw new Error("unexpected 304");
    expect(parsed.format).toBe("atom");
    expect(parsed.items).toHaveLength(MAX_ITEMS_PER_FETCH);
    expect(parsed.items[0]!.link).toMatch(/^https:\/\/atom\.example\/posts\/\d+$/);
    expect(stats.cancelled).toBe(true);
    expect(stats.bytesPulled).toBeLessThan(2 * 1024 * 1024);
  });

  test("returns partial prefix for oversized RSS with huge 200 KB CDATA entries and preserves safe <", async () => {
    const hugeBody = `Hello world x < 5 ${"<b>chunk</b> ".repeat(16_000)}<script>alert(1)</script>`;
    const chunks = [
      `<rss version="2.0"><channel><title>Heavy</title>`,
      ...Array.from(
        { length: 8 },
        (_, i) =>
          `<item><guid>h-${i}</guid><title>Heavy ${i}</title><link>https://heavy.example/${i}</link><content:encoded><![CDATA[${hugeBody}]]></content:encoded><pubDate>28 Dec 2026 0${i}:00:00 GMT</pubDate></item>`,
      ),
      `</channel></rss>`,
    ];
    let cancelled = false;
    const parsed = await fetchAndParseFeed("https://heavy.example/rss.xml", {
      nowIso: NOW_ISO,
      maxBytes: 128 * 1024,
      maxStreamBytes: 1024 * 1024,
      fetchImpl: async () =>
        new Response(
          createCountingStream(chunks, undefined, () => {
            cancelled = true;
          }),
          { status: 200, headers: { "content-type": "application/xml" } },
        ),
    });

    if (parsed.notModified) throw new Error("unexpected 304");
    expect(parsed.format).toBe("rss");
    expect(parsed.items.length).toBeGreaterThanOrEqual(3);
    expect(parsed.items.length).toBeLessThan(8);
    expect(parsed.truncated).toBe(true);
    expect(cancelled).toBe(true);
    for (const item of parsed.items) {
      expect(item.summary.length).toBeLessThanOrEqual(240);
      expect(item.summary).not.toContain("<![CDATA[");
      expect(item.summary).not.toContain("<script");
      expect(item.summary).toContain("x < 5");
    }
  });

  test("rejects oversized RSS with zero complete items before maxStreamBytes", async () => {
    let cancelled = false;
    const stream = createCountingStream(
      [
        `<rss version="2.0"><channel><item><title>Giant</title><link>https://giant.example/1</link><description>`,
        "A".repeat(200_000),
        "B".repeat(200_000),
        "C".repeat(200_000),
        `</description></item></channel></rss>`,
      ],
      undefined,
      () => {
        cancelled = true;
      },
    );

    await expect(
      fetchAndParseFeed("https://giant.example/rss.xml", {
        nowIso: NOW_ISO,
        maxBytes: 64 * 1024,
        maxStreamBytes: 256 * 1024,
        fetchImpl: async () =>
          new Response(stream, { status: 200, headers: { "content-type": "application/rss+xml" } }),
      }),
    ).rejects.toThrow(/maximum allowed size/i);
    expect(cancelled).toBe(true);
  });

  test("rejects oversized JSON Feed upfront by Content-Length and mid-stream by prefix", async () => {
    let pulled = 0;
    let cancelled = false;
    await expect(
      fetchAndParseFeed("https://json.example/feed.json", {
        fetchImpl: async () =>
          new Response(
            createCountingStream(
              [`{"version":"https://jsonfeed.org/version/1.1","items":[]}`],
              (n) => {
                pulled += n;
              },
              () => {
                cancelled = true;
              },
            ),
            {
              status: 200,
              headers: {
                "content-type": "application/feed+json",
                "content-length": String(MAX_FEED_BYTES + 1024),
              },
            },
          ),
      }),
    ).rejects.toThrow(/maximum allowed size/i);
    expect(pulled).toBe(0);
    expect(cancelled).toBe(true);

    let chunkedCancelled = false;
    await expect(
      fetchAndParseFeed("https://json.example/feed.txt", {
        maxBytes: 1024,
        fetchImpl: async () =>
          new Response(
            createCountingStream(
              [`{"version":"https://jsonfeed.org/version/1.1","items":[`, " ".repeat(2048), `]}`],
              undefined,
              () => {
                chunkedCancelled = true;
              },
            ),
            { status: 200, headers: { "content-type": "text/plain" } },
          ),
      }),
    ).rejects.toThrow(/maximum allowed size/i);
    expect(chunkedCancelled).toBe(true);
  });

  test("keeps full-document sorting for chronological feeds within MAX_FEED_BYTES", async () => {
    const items = Array.from({ length: 30 }, (_, i) => {
      const day = String((i % 28) + 1).padStart(2, "0");
      const month = i >= 28 ? "Dec" : "Nov";
      return `<item><guid>old-${i}</guid><title>Post ${i}</title><link>https://chrono.example/${i}</link><pubDate>${day} ${month} 2026 00:00:00 GMT</pubDate></item>`;
    }).join("");
    const xml = `<rss version="2.0"><channel><title>Chrono</title>${items}</channel></rss>`;

    const parsed = await fetchAndParseFeed("https://chrono.example/rss.xml", {
      nowIso: NOW_ISO,
      fetchImpl: async () =>
        new Response(xml, { status: 200, headers: { "content-type": "application/rss+xml" } }),
    });
    if (parsed.notModified) throw new Error("unexpected 304");
    expect(parsed.items).toHaveLength(20);
    expect(parsed.items[0]!.guid).toBe("old-29");
    expect(parsed.items[1]!.guid).toBe("old-28");
  });

  test("handles non-streaming response.body === null fallback cleanly", async () => {
    const hugeItems = Array.from(
      { length: 25 },
      (_, i) =>
        `<item><guid>nb-${i}</guid><title>Item ${i}</title><link>https://nb.example/${i}</link><description>${"x".repeat(400)}</description></item>`,
    ).join("");
    const rssXml = `<rss version="2.0"><channel>${hugeItems}</channel></rss>`;
    const fakeRssResponse = {
      status: 200,
      ok: true,
      headers: new Headers({ "content-type": "application/rss+xml" }),
      body: null,
      text: async () => rssXml,
    } as unknown as Response;

    const rssParsed = await fetchAndParseFeed("https://nb.example/rss.xml", {
      nowIso: NOW_ISO,
      maxBytes: 1024,
      maxStreamBytes: 256 * 1024,
      fetchImpl: async () => fakeRssResponse,
    });
    if (rssParsed.notModified) throw new Error("unexpected 304");
    expect(rssParsed.format).toBe("rss");
    expect(rssParsed.items).toHaveLength(20);

    const fakeJsonResponse = {
      status: 200,
      ok: true,
      headers: new Headers({ "content-type": "text/plain" }),
      body: null,
      text: async () => `{"items":[${" ".repeat(2048)}]}`,
    } as unknown as Response;

    await expect(
      fetchAndParseFeed("https://nb.example/feed.json", {
        nowIso: NOW_ISO,
        maxBytes: 1024,
        fetchImpl: async () => fakeJsonResponse,
      }),
    ).rejects.toThrow(/maximum allowed size/i);
  });
});
