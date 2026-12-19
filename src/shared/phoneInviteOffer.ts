import { LINK_SAY } from "./devices";

/** The device-invite card for a phone: the code to get the app, then the code to scan in it. */
export function phoneOffer(name: string | null) {
  return {
    cardId: "app-device-invite",
    title: name ? `Connect your ${name}` : "Connect your phone",
    paragraphs: [
      LINK_SAY.phone[0],
      "Open Devices here. If no phone has joined yet, it first shows the App Store code for an iPhone or iPad; once Infinitary is on your phone, I have the app shows the code to scan inside it. That link works once, for ten minutes. Only your click can make it, so I never see it.",
    ],
    label: "Show the code",
    decline: "Not now",
    arrival: { phone: true as const },
  };
}
