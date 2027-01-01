export const PICTURES_A_SECOND: number;
export function secondsOfPictures(
  item: {
    readonly recording: string;
    readonly startSeconds: number;
    readonly seconds: number;
    readonly blank?: boolean;
  },
  videos: string,
): Promise<{ readonly mimeType: "image/jpeg"; readonly bytes: Uint8Array }[][]>;
