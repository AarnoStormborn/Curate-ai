export const PRIVACY_VERSION = "2026-12-23";

/** The privacy notice, served at GET /api/privacy so the app and the server never disagree. */
export function privacyNotice(contact: string): string {
  const reach = contact ? `Write to ${contact}.` : "Ask whoever runs this service.";
  return `# Privacy notice

Curate AI is a free, non-commercial reading tool. This notice says what it keeps and where your data goes.

## What we keep about you
- **Your account:** your name, email address and avatar from Google sign-in, and a session cookie that keeps you signed in. We never see or store your Google password.
- **What you add:** papers you save, upload or import; your reading progress and time; highlights, notes and tags; collections; and your sources. Sources hold names, links and costs only. **Do not enter passwords, keys or tokens anywhere.**
- **Files you upload** are private to you. They are never shared with other people, never used to suggest anything to anyone else, and their text is read by the service so that you can search them. Nobody else can search or see it.

## Who can see it
Only you. Your library, notes, files and recommendations are never shown to other users. Suggestions such as related papers and "read next" are worked out from your own library by comparing numerical fingerprints of the text. Nothing here generates text about your reading.

## Where it is processed
The service runs on Cloudflare, which stores your data and files. To make search and suggestions work, the text of your papers and your search words are turned into numerical fingerprints by an embedding model run by Cloudflare (Workers AI).

## What else leaves the service
- **Search words** you type into Discover are sent to OpenAlex and arXiv, without your name, email or any account identifier.
- **Links you add** are fetched by the service to read the page. The address is checked first, and nothing is sent that identifies you.
- **Google** receives the sign-in request when you choose "Sign in with Google".
- Nothing is sold, and nothing is used for advertising.

## Uploads and rights
Upload only papers you are allowed to read and keep. We host your copy for you alone. If you are a rights holder and want something removed: ${reach.charAt(0).toLowerCase() + reach.slice(1)}

## Keeping and deleting
You can download everything we hold about you, and delete your account, at any time. Deleting your account removes your documents, files, notes, tags, collections, sources and sessions. Backups made by the operator are rotated and do not outlive the retention the operator sets.

## Contact
${reach}
`;
}
