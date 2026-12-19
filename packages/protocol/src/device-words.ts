import { MOST_ADMITTED } from "./device-key.ts";
import type { DeviceListItem, DeviceVia } from "./types.ts";

export const MOST_DEVICE_NAME_CHARS = 60;
export const UNNAMED_DEVICE = "Unnamed device";
export const DEVICES_HEADING = "Devices that can use your computer";
export const NO_DEVICES = "No other device can use your computer.";
export const ACCOUNT_REMOVAL_NOTE = "To remove a device signed in to your account, sign out on that device.";
export const NEW_DEVICE_TITLE = "A new device can use your computer";
export const REMOVAL_NOTE = "It will have to be allowed again before it can use navvied.";

const HOW_IT_CAME: Record<DeviceVia, string> = { account: "Signed in to your account", link: "Added with a link", website: "Website on your computer" };
const WHAT_IT_CAN_NOW: Record<DeviceVia, string> = { account: "is signed in to your account.", link: "was added with a link.", website: "was allowed as a website." };

export const isDeviceVia = (value: unknown): value is DeviceVia => typeof value === "string" && Object.hasOwn(HOW_IT_CAME, value);

const named = (name: string): string => name.trim() || UNNAMED_DEVICE;

const day = (at: number): string => new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

export const deviceName = (device: Pick<DeviceListItem, "name" | "here">): string => `${named(device.name)}${device.here ? " (this device)" : ""}`;

export const deviceSaid = (device: Pick<DeviceListItem, "via" | "added" | "used">): string =>
  `${HOW_IT_CAME[device.via]}${device.used ? `, last used ${day(device.used)}` : device.added ? `, added ${day(device.added)}` : ""}`;

export const newDeviceSaid = (device: Pick<DeviceListItem, "name" | "via">): string => `${named(device.name)} ${WHAT_IT_CAN_NOW[device.via]}`;

export const devicesLeftOutSaid = (left: number): string =>
  `${left === 1 ? "1 device" : `${left} devices`} cannot connect. This computer allows ${MOST_ADMITTED} devices. Remove or sign out the ones you no longer use.`;

export const REMOVED_KEY_SAID = "This device was removed from your account. Sign out, then sign in again to use it.";
export const COMPUTER_KEY_INVALID_SAID = "The computer's key is not valid. Update navvied on this computer.";
export const DEVICE_KEY_INVALID_SAID = "The device key is not valid. Sign out, then sign in again.";

export const ACCOUNT_UNHEARD_SAID = "Your account cannot be reached, so only devices paired with this computer can use it until it can.";

export const ACCOUNT_UNREACHED_SAID = "Your account could not be reached. Try again in a moment.";

export const joinFailedSaid = (why: string): string => `This computer could not join your account: ${why}`;
export const RELAY_REPLACED_SAID = "Another navvied now uses this computer's link, so this one stopped sharing. Close the other one, then share this computer again.";
export const SIGNED_OUT_SAID = "This computer was signed out of your navvied account. Sign in again.";
export const JOIN_FAILED_UNKNOWN = "Something went wrong. Try again in a moment.";

export const NOT_ALLOWED_CODE = "not-allowed";
export const NOT_ALLOWED_HERE = "It was not allowed on your computer.";

export const linkedDeviceName = (number: number): string => `Device ${number}`;

export const removalQuestion = (name: string): string => `Remove ${name}?`;

export const couldNotRemove = (name: string): string => `Could not remove ${name}.`;
