# Design System

OllaLink uses a monochrome palette and flat surface hierarchy across iOS, iPadOS, and Android. Color is restricted to a single 6 px connection status indicator; hierarchy relies on neutral contrast, hairline borders, and typography.

## Color Tokens

Theme mode follows system appearance by default and can be overridden in Settings (`system` / `light` / `dark`).

| Token | Light | Dark | Usage |
| :--- | :--- | :--- | :--- |
| `bg.canvas` | `#FFFFFF` | `#121212` | Chat background, settings backdrop |
| `bg.sidebar` | `#FAFAFA` | `#0E0E0E` | Sidebar / history drawer |
| `bg.surface` | `#F7F7F8` | `#1E1E1E` | Composer, cards, sheets, user message bubble |
| `bg.surfaceElevated` | `#EFEFF1` | `#262626` | Active selections, pills, secondary buttons |
| `bg.codeBlock` | `#F4F4F6` | `#181818` | Fenced Markdown code blocks |
| `border.hairline` | `#E5E5E5` | `#2A2A2A` | Container borders and dividers |
| `border.strong` | `#D1D1D6` | `#3A3A3A` | Focused input borders, active OTP cell |
| `text.primary` | `#111111` | `#EDEDED` | Primary text, headings, icons |
| `text.secondary` | `#666666` | `#8E8E93` | Secondary labels, metadata |
| `text.muted` | `#9A9A9A` | `#636366` | Placeholders, collapsed reasoning text |
| `action.primaryBg` | `#111111` | `#FFFFFF` | Primary buttons (send, stop, confirm) |
| `action.primaryFg` | `#FFFFFF` | `#111111` | Foreground on primary buttons |
| `status.onlineDot` | `#4CAF7A` | `#3D9970` | Connected status dot (6 x 6 px) |
| `status.offlineDot` | `#B0B0B5` | `#525255` | Disconnected status dot (6 x 6 px) |

## Typography

- **UI and prose**: System sans (`SF Pro` on iOS/iPadOS, `Roboto` on Android).
- **Technical metadata & code**: `JetBrains Mono` (`tabular-nums`) for model names, file sizes, transfer speed, `tok/s`, fingerprints, code blocks, and pairing codes.

## Layout & Responsive Breakpoints

Implemented in `apps/mobile/src/theme/layout.ts` via `useWindowDimensions()`:

| Width | Class | Behavior |
| :--- | :--- | :--- |
| `< 700 pt` | Compact (iPhone / Slide Over) | Full-width chat stream, slide-over history drawer, bottom sheets |
| `700 – 959 pt` | Medium tablet (iPad mini / 11" portrait) | Centered reading and composer rail (`maxWidth: 700 pt`), centered modal cards (`maxWidth: 540 pt`) |
| `>= 960 pt` | Wide tablet (iPad Pro 13" / landscape) | Collapsible persistent left sidebar (`268 – 290 pt`), centered content rail (`maxWidth: 760 pt`), centered modal cards (`maxWidth: 540 – 620 pt`) |

## Component Notes

- Assistant responses render as borderless full-width Markdown streams rather than chat bubbles.
- `<think>` blocks stream in muted typography and collapse automatically once answer text starts.
- Overlays (`SideDrawer`, `ModelPickerSheet`, `DiscoverySheet`, `SettingsModal`) are rendered as in-tree animated layers rather than native `<Modal>` to maintain consistent gesture and keyboard handling on iOS.
- Attachment actions open an inline popover anchored above the composer `+` button.
