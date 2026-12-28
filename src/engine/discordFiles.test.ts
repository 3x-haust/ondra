import { describe, expect, it } from "vitest";
import { farLinks, localLinks, localPath, openClick, openRow, takePictures } from "./discordFiles";

const kinds: Record<string, "file" | "folder" | "none"> = {
  "/var/folders/8r/T/ondra-scratch/build/Products/Debug/": "folder",
  "/Users/me/out/report.pdf": "file",
  "/Users/me/out/huge.mov": "file",
};
const kind = async (p: string) => kinds[p] ?? "none";

describe("this Mac's files and folders in what goes to Discord", () => {
  it("reads a link's target as a path here, and leaves web links alone", () => {
    expect(localPath("file:///Users/me/a%20b.txt")).toBe("/Users/me/a b.txt");
    expect(localPath("<file:///tmp/x>")).toBe("/tmp/x");
    expect(localPath("https://example.com/a")).toBeUndefined();
    expect(localPath("#top")).toBeUndefined();
  });

  it("a file goes up with the message, a folder gets a button and a missing file stays private", async () => {
    const out = await localLinks(
      "깔려 있는 Orbit 끄고 [테스트 빌드 폴더](file:///var/folders/8r/T/ondra-scratch/build/Products/Debug/)에 있는 걸로 열어 봐. [보고서](/Users/me/out/report.pdf), [영상](/Users/me/out/huge.mov), [없는 것](/Users/me/gone.txt), ![shot](/x.png) [사이트](https://a.dev)",
      kind,
    );
    expect(out.text).toBe("깔려 있는 Orbit 끄고 테스트 빌드 폴더에 있는 걸로 열어 봐. 보고서, 영상, 없는 것 (첨부할 파일을 읽지 못했어요), shot (첨부할 파일을 읽지 못했어요) [사이트](https://a.dev)");
    expect(out.files).toEqual(["/Users/me/out/report.pdf", "/Users/me/out/huge.mov"]);
    expect(out.open.map((o) => o.label)).toEqual(["테스트 빌드 폴더"]);
  });

  it("a picture on this Mac goes up and its words go away", async () => {
    const out = await localLinks("아까 판 띄운다 해놓고 안 올렸네\n![](/tmp/metachess/board.png)", async (p) => (p === "/tmp/metachess/board.png" ? "file" : "none"));
    expect(out).toMatchObject({ text: "아까 판 띄운다 해놓고 안 올렸네", files: ["/tmp/metachess/board.png"] });
  });

  it("a video in a folder with spaces or brackets in its name goes up like a picture does", async () => {
    const dir = "/Users/me/Library/Application Support/dev.ondra/artifacts/t1";
    const files = [`${dir}/reel.mp4`, `${dir}/report (1).pdf`, `${dir}/a b.txt`];
    const has = async (p: string) => (files.includes(p) ? "file" as const : "none" as const);
    const shown = takePictures(`릴스 완성했어요\n[완성 릴스 MP4](${files[0]})\n![](${dir}/shot.png)\n![](<${dir}/two.png>)`);
    expect(shown.paths).toEqual([`${dir}/shot.png`, `${dir}/two.png`]);
    expect(await localLinks(shown.text.trim(), has)).toEqual({ text: "릴스 완성했어요\n완성 릴스 MP4", files: [files[0]], open: [] });
    expect((await localLinks(`[[초안] 보고서](${files[1]}), [글](${files[2].replace(/ /g, "%20")}) (끝)`, has)).files).toEqual([files[1], files[2]]);
    expect((await farLinks(`[영상](${files[0]})`, async (p) => (p === files[0] ? "/cache/reel.mp4" : undefined))).files).toEqual(["/cache/reel.mp4"]);
  });

  it("a bare file:// link too", async () => {
    const out = await localLinks("여기 file:///Users/me/out/report.pdf 있어", kind);
    expect(out).toMatchObject({ text: "여기 report.pdf 있어", files: ["/Users/me/out/report.pdf"] });
  });

  it("each button finds its place again when clicked", () => {
    const [row] = openRow([{ label: "테스트 빌드 폴더", path: "/a/Debug" }]) as { components: { custom_id: string; label: string }[] }[];
    expect(row.components[0].label).toBe("테스트 빌드 폴더");
    expect(openClick(row.components[0].custom_id)).toEqual({ path: "/a/Debug" });
    expect(openClick("ondra:open:gone")).toEqual({ path: undefined });
    expect(openClick("ondra:pick:x")).toBeUndefined();
  });
});

describe("another Mac's files in what goes to Discord", () => {
  it("a file it can fetch from there goes up as an attachment; a failed fetch exposes no local path", async () => {
    const out = await farLinks("PDF 여기 [리서치 PDF](/Users/lyu/r/report.pdf), 폴더는 [작업](/Users/lyu/r/)", async (p) => (p.endsWith(".pdf") ? "/cache/report.pdf" : undefined));
    expect(out.files).toEqual(["/cache/report.pdf"]);
    expect(out.open).toEqual([]);
    expect(out.text).toBe("PDF 여기 리서치 PDF, 폴더는 작업 (첨부할 파일을 읽지 못했어요)");
  });
});
