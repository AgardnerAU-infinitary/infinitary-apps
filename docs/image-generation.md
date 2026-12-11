# Image generation

A crewmate makes a picture its work needs, such as an icon, a sprite or an illustration, with its `generate_image` tool: OpenAI's image model through the person's Codex plan, counted on its allowance.
The Image generation list in Settings > Intelligence, after Web search, names where a crewmate may make pictures, each with a switch.

## The list

- **Codex**: the person's Codex plan, counted on its allowance; prompts and pictures go to OpenAI.
  Shown only while a Codex account that is on and whose plan is not Free is connected, here or on a computer that runs work.

The row starts on.
`SettingsStore` is the one writer of the choice (`getImageGeneration`, `setImageGenerationRow`) under the key `image-generation`, which keeps only a row the person switched; a row never switched is on, and a row a newer build added is kept as it is.
The renderer reads and writes it through `inf:settings:image-generation:get` and `inf:settings:image-generation:set` (`src/shared/channels/settings.ts`), and the list is drawn by `ImageGenerationSection.tsx`, read again whenever the accounts or allowance readings here or on a computer that runs work change.
The rows shown and their switches are one function, `imageGenerationView` (`src/shared/imageGeneration.ts`); with no row the list takes no room.
The row is a Settings row with a switch, so Tab reaches it and Space turns it on or off.

The phone shows no Image generation list: turning it on or off stays on the computer (`docs/ios.md`).

## Which crewmate is served the tool

A crewmate session is served `generate_image`, and one line saying it may make pictures with it (`CREWMATE_PICTURES_LINE`, `src/core/orchestrator/crewSession.ts`), when it opens and all of these hold (`crewImages`, `src/core/orchestrator/crewImages.ts`):

- the Codex switch is on;
- the computer the crewmate runs on has a Codex account that is on, whose plan is not Free, and that no refusal for its plan marked (`imageAccountServes`, `src/shared/imageGeneration.ts`);
- the crewmate is not an unsafe data reader, which writes no file;
- on a computer that runs work, that computer's hello lists the `image-generation` change (`src/shared/contract-changes/image-generation.md`).

The home reads each computer's accounts and allowance the same way, through the computer port's `signIns` side (`ComputerPort.atMachine`, `src/core/computers/computers.ts`): its own as they stand, another computer's as it last said them.
OpenAI's Free plans make no pictures; the Codex usage reading names them `free` or `free_workspace` (`isFreePlan`).
A plan not yet read is not called Free, and the provider's own refusal then stops the call.
A request refused for the account's plan marks that account (`PlanRefusals`, `src/core/image/imageService.ts`) until its plan reading changes, for as long as the app runs; the computer whose account it is keeps the mark and tries that account no more meanwhile.
Here the mark also stops serving the tool and showing the Codex row for that account.
On a computer that runs work the home decides serving and the row from that computer's own readings, which carry no marks, so a marked account there keeps the tool, its line and the row, and each call there answers with the plan words and sends nothing.
After an app restart the marks are gone, so one more request per marked account goes out before its refusal marks it again.

The allowance is read at each call, not when the session opens: an account may make a picture only while its allowance is left or it keeps going on credits (`imageAccountDraws`, `answersOnCredits`).

## One call

`generateImage` (`src/core/image/imageService.ts`) runs a call on the crewmate's own computer and never throws:

1. It refuses before anything is sent: an empty prompt, more than 5 reference pictures, a path that is not a new `.png` inside the working copy or task folder, a reference that is not a whole PNG, JPEG or WebP picture inside those folders (`readPicture`, `src/core/pictureFormat.ts`), or references larger than 50 MB together, OpenAI's bound on one request's input (`src/core/image/pictureFiles.ts`).
   A path is resolved through its real folders, so a link never leads out.
2. It orders the accounts that may draw (`imageAccountsToTry`): the crewmate's own Codex account first when it has one, then the others.
   With none it names why in fixed words: the switch is off, no Codex account is on, the plan is Free or was refused, or the allowance is spent.
   A home that cannot be asked for the switch has words of its own, and nothing is sent.
3. Before each later account it reads the switch and that account again, so a switch turned off or an allowance spent meanwhile stops it.
4. It runs one picture session on that account (`runCodexImage`, `src/core/pi/codexImage.ts`), on the cheapest Codex model work may use, at low thinking.
5. Only a limit passes the call to the next account; any other failure is the picture's own, and the crewmate reads fixed words for it, never the provider's.

The picture is checked to be a whole PNG and written as a new file that never replaces one (`writeNewFile`), and the answer gives the path, the size, whether it has transparent pixels, and the picture itself for the crewmate to look at.
To change it, the crewmate calls again with it as a reference and a new path.

## The picture session

`runCodexImage` opens a one-turn Pi session with no tools of its own, from the drive's root so no path of a working copy leaves with it, told only `IMAGE_INSTRUCTION`; its one prompt is the crewmate's prompt, with the reference pictures attached.
The session, its runtime proxy and its run are the ones Codex web search uses (`src/core/pi/hostedToolSession.ts`); the proxy rewrites each request body (`imagePayload`): the hosted `image_generation` tool as its one tool, with model `gpt-image-2`, `output_format` `png` and the asked background and size, which the backend may answer with another size; `tool_choice` `required`; and `store` false, so nothing is kept with the provider.
Pi drops hosted-tool items from the assistant message, so the proxy reads the provider's own stream events (`ImageCapture`): the picture is the base64 `result` of the finished `image_generation_call` item.
An error in the stream is read by its code only: a moderation refusal, a limit, an unsupported request or a plan without image generation each have fixed words.
A call takes at most 5 minutes (`IMAGE_TIMEOUT_MS`).

Only the prompt and the reference pictures leave the computer, to OpenAI.

## Usage and Activity

What a picture session spent is booked on the account it ran on, under the task that asked (`recordUsage`, `docs/usage.md`): its turns' usage, with the image tool's own tokens, which the Responses API reports apart (`response.tool_usage.image_gen`), added to its input and output.
Those tokens' estimated cost is priced at `gpt-image-2`'s listed rates, which Pi's catalog keeps only among OpenRouter's image models (`openrouter`, `openai/gpt-image-2`), with output picture tokens at its picture rate; when that listing is missing they add no cost, and the turns keep their own model's prices.
Its Activity line reads `Made a picture: <path>` once the call's answer says the picture was written (`CrewActions`, `src/core/tasks/crewActions.ts`); a refused or unfinished call reads as nothing.

## Where it runs

A picture is made on the crewmate's own computer, on that computer's own Codex accounts, in its own folders; the switch is always the home's.
For a crewmate here the home makes it (`HomeImages`, `src/core/image/homeImages.ts`).
On a computer that runs work it is made there, beside the crewmate (`conversationImages`, `src/core/helper/besideImages.ts`), only when the home named `generate_image` among the session's tools.
That computer asks its home `inf:work:image-choice` before each call and again before each later account, which answers the switch and the Codex model to use, since only the home knows which models work may use; an unanswered ask sends nothing, and the crewmate reads that the home could not be asked.
That computer keeps the plan refusals of its own accounts.
What a picture spent there is booked at the home with `inf:work:image-usage`, on the account and model it ran on there.
