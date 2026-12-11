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
  description: `Make one picture with OpenAI's image model through the person's Codex plan and save it as a new PNG. Only the prompt and the references you name leave your conversation, to OpenAI. For a change, call again with the picture as a reference and a new path.`,
  parameters: Type.Object({
    prompt: Type.String({
      description: "What the picture shows: subject, style, colors, framing and any text.",
    }),
    path: Type.String({
      description:
        "A new .png path in your working copy or task folder; an existing file is never replaced.",
    }),
    references: Type.Optional(
      Type.Array(Type.String(), {
        description: `Up to ${MAX_REFERENCES} PNG, JPEG or WebP pictures in your working copy or task folder for it to follow.`,
      }),
    ),
    size: Type.Optional(
      stringEnum(IMAGE_SIZES, {
        description: "Width x height in pixels; the model may make another.",
      }),
    ),
    background: Type.Optional(
      stringEnum(IMAGE_BACKGROUNDS, {
        description: "transparent for a sprite or icon.",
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
