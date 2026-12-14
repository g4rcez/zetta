/**
 * What kind of client a sign-in session belongs to, stored on the session when it is made: a browser tab, the Zetta desktop app's own
 * window, the Zetta phone app, or a phone's browser paired from a QR code. It says which door the person came through; what the device is (iPhone, Mac) is read from
 * the user-agent text (`@zetta/core/user-agent`).
 */
export const SESSION_CLIENTS = ["browser", "desktop_app", "mobile_app", "paired_phone"] as const;
export type SessionClient = (typeof SESSION_CLIENTS)[number];

/** A session counts as online while the live channel (`/api/events`) has touched it this recently. */
export const SESSION_ONLINE_SECONDS = 90;
