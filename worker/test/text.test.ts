import { describe, it, expect } from "vitest";
import { htmlToText } from "../src/text.js";
import { leverPostingToRawJob } from "../src/fetchers/lever.js";

describe("htmlToText", () => {
  it("handles entity-encoded markup", () => {
    expect(htmlToText("&lt;p&gt;Hello &amp;amp; welcome&lt;/p&gt;&lt;ul&gt;&lt;li&gt;A&lt;/li&gt;&lt;li&gt;B&lt;/li&gt;&lt;/ul&gt;"))
      .toBe("Hello & welcome\n\n- A\n- B");
  });
  it("converts blocks and strips tags", () => {
    expect(htmlToText("<h2>Title</h2><p>One<br>Two</p><b>bold</b>")).toBe("Title\n\nOne\nTwo\nbold");
  });
  it("decodes named and numeric entities", () => {
    expect(htmlToText("a&nbsp;b &rsquo; &ndash; &mdash; &hellip; &#39; &#x41; &apos; &ldquo;x&rdquo;"))
      .toBe("a b ’ – — … ' A ' “x”");
  });
  it("leaves unknown entities and handles empty", () => {
    expect(htmlToText("&foo; x")).toBe("&foo; x");
    expect(htmlToText("")).toBe("");
  });
});

describe("leverPostingToRawJob", () => {
  it("maps description, lists and additional", () => {
    const j = leverPostingToRawJob({
      id: "1", text: "Eng", hostedUrl: "u", categories: { location: "Lisbon" },
      descriptionPlain: "About us",
      lists: [{ text: "Requirements", content: "<li>TS</li><li>SQL</li>" }],
      additionalPlain: "Equal opportunity",
    });
    expect(j.description).toBe("About us\n\nRequirements\n- TS\n- SQL\n\nEqual opportunity");
    expect(j.locationText).toBe("Lisbon");
  });
  it("caps at 5000 and omits when empty", () => {
    expect(leverPostingToRawJob({ id: "1", text: "t", hostedUrl: "u", descriptionPlain: "x".repeat(9000) }).description).toHaveLength(5000);
    expect(leverPostingToRawJob({ id: "1", text: "t", hostedUrl: "u" }).description).toBeUndefined();
  });
});
