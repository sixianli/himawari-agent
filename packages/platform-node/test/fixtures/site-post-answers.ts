export const siteRegistry = [
  {
    provider_name: "X",
    provider_url: "http://www.x.com/",
    endpoints: [
      {
        schemes: ["https://x.com/*", "https://x.com/*/status/*", "https://*.x.com/*/status/*"],
        url: "https://publish.x.com/oembed",
      },
    ],
  },
  {
    provider_name: "Twitter",
    provider_url: "http://www.twitter.com/",
    endpoints: [
      {
        schemes: ["https://twitter.com/*", "https://*.twitter.com/*/status/*"],
        url: "https://publish.twitter.com/oembed",
      },
    ],
  },
  {
    provider_name: "TikTok",
    provider_url: "http://www.tiktok.com/",
    endpoints: [
      { schemes: ["https://www.tiktok.com/*/video/*"], url: "https://www.tiktok.com/oembed" },
    ],
  },
  {
    provider_name: "Instagram",
    provider_url: "https://instagram.com",
    endpoints: [
      {
        schemes: ["https://www.instagram.com/p/*"],
        url: "https://graph.facebook.com/v16.0/instagram_oembed",
      },
    ],
  },
];

const tweet = (input: {
  readonly url: string;
  readonly author: string;
  readonly handle: string;
  readonly paragraph: string;
  readonly date: string;
}) => ({
  url: input.url,
  author_name: input.author,
  author_url: `https://x.com/${input.handle}`,
  html: `<blockquote class="twitter-tweet"><p lang="en" dir="ltr">${input.paragraph}</p>&mdash; ${input.author} (@${input.handle}) <a href="${input.url}?ref_src=twsrc%5Etfw">${input.date}</a></blockquote>\n<script async src="https://platform.x.com/widgets.js" charset="utf-8"></script>\n\n`,
  width: 550,
  height: null,
  type: "rich",
  cache_age: "3153600000",
  provider_name: "X",
  provider_url: "https://x.com",
  version: "1.0",
});

export const shortTweet = tweet({
  url: "https://x.com/jack/status/20",
  author: "jack",
  handle: "jack",
  paragraph: "just setting up my twttr",
  date: "March 21, 2006",
});

export const pictureTweet = tweet({
  url: "https://x.com/elonmusk/status/1585341984679469056",
  author: "Elon Musk",
  handle: "elonmusk",
  paragraph:
    'Entering Twitter HQ – let that sink in! <a href="https://t.co/D68z4K2wq7">pic.twitter.com/D68z4K2wq7</a>',
  date: "October 26, 2022",
});

export const longTweet = tweet({
  url: "https://x.com/karpathy/status/1886192184808149383",
  author: "Andrej Karpathy",
  handle: "karpathy",
  paragraph:
    "There&#39;s a new kind of coding I call &quot;vibe coding&quot;, where you fully give in to the vibes, embrace exponentials, and forget that the code even exists. It&#39;s possible because the LLMs (e.g. Cursor Composer w Sonnet) are getting too good. Also I just talk to Composer with SuperWhisper…",
  date: "February 2, 2025",
});

export const profileAnswer = {
  url: "https://x.com/karpathy",
  title: "",
  html: '<a class="twitter-timeline" href="https://x.com/karpathy?ref_src=twsrc%5Etfw">Posts by karpathy</a>\n',
  type: "rich",
  provider_name: "X",
  version: "1.0",
};

export const videoAnswer = {
  version: "1.0",
  type: "video",
  title: "Scramble up ur name",
  author_name: "Scout",
  author_url: "https://www.tiktok.com/@scout2015",
  html: '<iframe src="https://www.tiktok.com/player/v1/6718335390845095173"></iframe>',
  provider_name: "TikTok",
};
