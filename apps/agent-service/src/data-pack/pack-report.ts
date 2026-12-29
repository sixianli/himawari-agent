export interface PackReportItem {
  readonly name: string;
  readonly reason: string;
}

export interface PackReportSection {
  readonly title: string;
  readonly explanation: string;
  readonly items: readonly PackReportItem[];
}

export class PackReport {
  readonly #masked: PackReportItem[] = [];
  readonly #missing: PackReportItem[] = [];
  readonly #unchecked: PackReportItem[] = [];
  #pictures = 0;
  #maskedPlaces = 0;

  masked(name: string, reason: string, places = 1): void {
    this.#masked.push({ name, reason });
    this.#maskedPlaces += places;
  }

  missing(name: string, reason: string): void {
    this.#missing.push({ name, reason });
  }

  unchecked(name: string, reason: string): void {
    this.#unchecked.push({ name, reason });
  }

  picture(): void {
    this.#pictures += 1;
  }

  get maskedCount(): number {
    return this.#maskedPlaces;
  }

  get missingCount(): number {
    return this.#missing.length;
  }

  sections(neverIncluded: readonly PackReportItem[]): readonly PackReportSection[] {
    const unchecked =
      this.#pictures === 0
        ? this.#unchecked
        : [
            {
              name: `${this.#pictures} 个图片、录音和视频`,
              reason: "原样放进来了。里面拍到或说出来的密码查不出来，发给别人前请自己看一眼。",
            },
            ...this.#unchecked,
          ];
    return [
      {
        title: "换成占位符的",
        explanation: "里面有密码或密钥，那一段换成了占位符，别的字没动。",
        items: this.#masked,
      },
      { title: "没能放进来的", explanation: "", items: this.#missing },
      { title: "没法检查有没有密码的", explanation: "", items: unchecked },
      { title: "本来就不放的", explanation: "", items: neverIncluded },
    ].filter(({ items }) => items.length > 0);
  }
}

const plain = (text: string) =>
  text.replace(/[\r\n]+/gu, " ").replace(/([\\`*_[\]<>#|])/gu, "\\$1");

export function reportMarkdown(sections: readonly PackReportSection[], exportedAt: string): string {
  return [
    "# 没放进去的",
    "",
    `这份压缩包打于 ${exportedAt}。`,
    "",
    ...sections.flatMap((section) => [
      `## ${section.title}`,
      "",
      ...(section.explanation === "" ? [] : [section.explanation, ""]),
      ...section.items.map((item) => `- ${plain(item.name)}：${plain(item.reason)}`),
      "",
    ]),
  ].join("\n");
}
