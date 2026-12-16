import { atom } from 'jotai';

/**
 * The `at` timestamp of the last crashed-session indication the user has seen
 * on the eye button (0 = none). Set when the eye is tapped; a NEWER crash
 * (status.lastEnded.at > acknowledged) shows the red eye-off again.
 */
export const insomniaCrashSeenAtom = atom(0);
