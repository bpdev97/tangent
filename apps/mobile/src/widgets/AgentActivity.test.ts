// Tangent(FORK-PUSH-001): upstream removed this file; the fork keeps its deep-link tests.
import { describe, expect, it, vi } from "vite-plus/test";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Native SwiftUI and WidgetKit cannot load in the Node layout test.
vi.mock("@expo/ui/swift-ui", () => ({
  Button: "Button",
  HStack: "HStack",
  Image: "Image",
  Link: "Link",
  Spacer: "Spacer",
  Text: "Text",
  VStack: "VStack",
  ZStack: "ZStack",
}));

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Native SwiftUI and WidgetKit cannot load in the Node layout test.
vi.mock("@expo/ui/swift-ui/modifiers", () => ({
  accessibilityElement: (value: unknown) => value,
  accessibilityLabel: (value: unknown) => value,
  background: (value: unknown) => value,
  buttonStyle: (value: unknown) => value,
  clipShape: (value: unknown) => value,
  monospacedDigit: () => "monospacedDigit",
  activityBackgroundTint: (value: unknown) => value,
  font: (value: unknown) => value,
  foregroundStyle: (value: unknown) => value,
  frame: (value: unknown) => value,
  layoutPriority: (value: unknown) => value,
  lineLimit: (value: unknown) => value,
  minimumScaleFactor: (value: unknown) => value,
  padding: (value: unknown) => value,
  resizable: (value: unknown) => value,
  widgetURL: (value: unknown) => ({ widgetURL: value }),
}));

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Native SwiftUI and WidgetKit cannot load in the Node layout test.
vi.mock("expo-widgets", () => ({
  createLiveActivity: vi.fn((name: string, layout: unknown) => ({ layout, name })),
}));

import type { LiveActivityLayout } from "expo-widgets";
import VoiceWidget from "./TangentVoiceActivity";
import AgentActivityWidget, {
  type AgentActivityProps,
  type AgentActivityRowProps,
} from "./AgentActivity";

// The mocked createLiveActivity hands back the layout function the widget registers.
const AgentActivity = (
  AgentActivityWidget as unknown as {
    readonly layout: (props: AgentActivityProps, environment: never) => LiveActivityLayout;
  }
).layout;

function makeRow(overrides: Partial<AgentActivityRowProps>): AgentActivityRowProps {
  return {
    environmentId: "env-1",
    threadId: "thread-1",
    projectTitle: "Project",
    threadTitle: "Thread",
    modelTitle: "gpt-5.4",
    phase: "running",
    status: "Working",
    updatedAt: "2026-05-25T13:07:00.000Z",
    deepLink: "/threads/env-1/thread-1",
    ...overrides,
  };
}

const props = {
  title: "T3 Code",
  subtitle: "Agent work in progress",
  activeCount: 1,
  updatedAt: "2026-05-25T13:07:00.000Z",
  activities: [],
} satisfies AgentActivityProps;

const environment = {
  colorScheme: "dark",
  isLuminanceReduced: false,
} as const;

describe("AgentActivity widget layout", () => {
  it("deep links the banner to the row that needs attention", () => {
    const layout = AgentActivity(
      {
        ...props,
        activeCount: 2,
        activities: [
          makeRow({}),
          makeRow({
            threadId: "thread-2",
            phase: "waiting_for_approval",
            status: "Approval",
            deepLink: "/threads/env-1/thread-2",
          }),
        ],
      },
      environment as never,
    );
    expect(JSON.stringify(layout.banner)).toContain(
      '"widgetURL":"bpdev-code://threads/env-1/thread-2"',
    );
  });

  it("deep links the banner to the first row when nothing needs attention", () => {
    const layout = AgentActivity({ ...props, activities: [makeRow({})] }, environment as never);
    expect(JSON.stringify(layout.banner)).toContain(
      '"widgetURL":"bpdev-code://threads/env-1/thread-1"',
    );
  });

  it("opens the tapped row's own thread from the banner and the expanded island", () => {
    const layout = AgentActivity(
      {
        ...props,
        activeCount: 1,
        activities: [
          makeRow({ threadTitle: "Still working" }),
          makeRow({
            threadId: "thread-2",
            threadTitle: "Just finished",
            phase: "completed",
            status: "Done",
            deepLink: "/threads/env-1/thread-2",
          }),
        ],
      },
      environment as never,
    );
    for (const presentation of [layout.banner, layout.expandedBottom]) {
      const rendered = JSON.stringify(presentation);
      expect(rendered).toContain('"destination":"bpdev-code://threads/env-1/thread-1"');
      expect(rendered).toContain('"destination":"bpdev-code://threads/env-1/thread-2"');
    }
  });

  it("omits the deep link for unsafe paths and empty aggregates", () => {
    expect(JSON.stringify(AgentActivity(props, environment as never))).not.toContain("widgetURL");
    expect(
      JSON.stringify(
        AgentActivity(
          { ...props, activities: [makeRow({ deepLink: "//evil.example" })] },
          environment as never,
        ),
      ),
    ).not.toMatch(/widgetURL|destination/);
  });
});

// Tangent(FORK-LIVE-001): CarPlay disables interactive elements in the small presentation.
it("keeps the voice controls on iPhone and shows the same call status in CarPlay", () => {
  const { layout } = VoiceWidget as unknown as {
    layout: (
      props: { title: string; muted: boolean; startedAt: number },
      env: typeof environment,
    ) => LiveActivityLayout;
  };
  const call = { title: "Release checklist", muted: true, startedAt: 1000 };
  const muted = layout(call, environment);
  const small = JSON.stringify(muted.bannerSmall);
  expect(small).toContain(call.title);
  expect(small).toContain("Muted");
  expect(small).not.toContain("Button");
  for (const surface of [muted.banner, muted.expandedBottom]) {
    const row = JSON.stringify(surface);
    expect(row).toContain(call.title);
    expect(row).toContain('"target":"unmute"');
    expect(row).toContain('"target":"hang-up"');
  }
  expect(JSON.stringify(layout({ ...call, muted: false }, environment).banner)).toContain(
    '"target":"mute"',
  );
});
