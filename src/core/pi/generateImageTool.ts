import { Type } from "typebox";
import { MAX_REFERENCES } from "../image/pictureFiles";
import { callWithSignal, crewmateTool, stringEnum } from "../session/tools";
import { IMAGE_BACKGROUNDS, IMAGE_SIZES } from "./codexImage";

/**
 * A crewmate's picture tool (INF-11689's approved plan;
 * docs/image-generation.md): one picture from OpenAI's image model through
 * a Codex plan, written as a new PNG in the working copy or task folder.
 * Served only while a Codex account here may make pictures and its switch
 * is on when the session opens; each call reads the switch and the
 * allowance again.
 */
export const GENERATE_IMAGE_TOOL_NAME = "generate_image";

// i18n-exempt: a tool definition served to the crewmate's model
export const GENERATE_IMAGE_TOOL = crewmateTool({
  name: GENERATE_IMAGE_TOOL_NAME,
  label: "Make a picture",
  description: `Make one picture with OpenAI's image model through the person's Codex plan, counted on its allowance, and save it as a new PNG. Only the prompt and the reference pictures you name leave your conversation, to OpenAI. The answer gives the path, size and transparency, and shows the picture: look at it before you use it, and for a change call again with it as a reference and a new path.`,
  parameters: Type.Object({
    prompt: Type.String({
      description:
        "What the picture shows and how it looks, in full: subject, style, colors, framing and any text in it.",
    }),
    path: Type.String({
      description:
        "Where to save it: a new .png path in your working copy or task folder, relative to your working copy or absolute. An existing file is never replaced.",
    }),
    references: Type.Optional(
      Type.Array(Type.String(), {
        description: `Up to ${MAX_REFERENCES} pictures (PNG, JPEG or WebP) in your working copy or task folder that the picture follows, such as an earlier frame.`,
      }),
    ),
    size: Type.Optional(
      stringEnum(IMAGE_SIZES, {
        description:
          "Width x height in pixels to ask for; the model may make another size, which the answer gives. auto lets the model pick.",
      }),
    ),
    background: Type.Optional(
      stringEnum(IMAGE_BACKGROUNDS, {
        description: "transparent for a sprite or icon on no background; auto lets the model pick.",
      }),
    ),
  }),
  bind: ({ onGenerateImage }) =>
    onGenerateImage &&
    (async (params, signal) => {
      const { isError: _error, ...output } = await callWithSignal(
        onGenerateImage,
        [params],
        signal,
      );
      return output;
    }),
});
