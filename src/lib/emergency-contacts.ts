/**
 * Emergency numbers shown in the map's contact directory.
 *
 * These are national/state-level short codes, dialled as-is from any phone
 * in Kerala — they are deliberately not formatted or prefixed so that the
 * `tel:` links work unchanged on mobile.
 */
export interface EmergencyContact {
  label: string;
  number: string;
  description: string;
}

export const EMERGENCY_CONTACTS: EmergencyContact[] = [
  {
    label: "District Control Room",
    number: "1077",
    description: "District-level disaster response and local coordination",
  },
  {
    label: "State Control Room",
    number: "1070",
    description: "Kerala state emergency operations centre",
  },
  {
    label: "Police",
    number: "100",
    description: "Police emergency response",
  },
  {
    label: "Ambulance",
    number: "108",
    description: "Medical emergency and ambulance dispatch",
  },
];
