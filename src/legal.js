'use strict';
// Public Privacy Policy and Terms of Service pages (/privacy, /terms). Google asks for both when an app uses the
// YouTube Data API (OAuth consent screen). Text is filled in from Settings → Channel (name, link, contact email).
const store = require('./store');

const UPDATED = '6 December 2026';
const GTM_ID = 'GTM-5H9QQSZF';
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Google Tag Manager: the snippet the site owner gave, plus the "gtm.start" event GTM needs to start
const GTM_HEAD = `<script>
  window.dataLayer = window.dataLayer || [];
  function gtag(){dataLayer.push(arguments);}
  gtag('js', new Date());
  dataLayer.push({'gtm.start': new Date().getTime(), event: 'gtm.js'});
</script>
<script async src="https://www.googletagmanager.com/gtm.js?id=${GTM_ID}"></script>`;
const GTM_BODY = `<noscript><iframe src="https://www.googletagmanager.com/ns.html?id=${GTM_ID}" height="0" width="0" style="display:none;visibility:hidden"></iframe></noscript>`;

function info(host) {
  const ch = store.getSetting('channel', {}) || {};
  return {
    name: ch.name || 'Documentary Channel', url: ch.url || '', site: `https://${host || 'documentarychannel.live'}`,
    email: ch.contact_email || process.env.LEGAL_EMAIL || '',
  };
}
const contact = (i) => i.email ? `<a href="mailto:${esc(i.email)}">${esc(i.email)}</a>` : (i.url ? `the contact details on our YouTube channel's About page (<a href="${esc(i.url)}">${esc(i.url)}</a>)` : 'the contact details on our YouTube channel\'s About page');

function page(title, body, i) {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · ${esc(i.name)}</title>
${GTM_HEAD}
<style>
body{margin:0;background:#f7f4ee;color:#26221d;font:16px/1.65 Georgia,'Times New Roman',serif}
main{max-width:760px;margin:0 auto;padding:48px 22px 72px}
h1{font-size:34px;line-height:1.2;margin:0 0 6px}h2{font-size:21px;margin:34px 0 8px}
.meta{color:#7a7166;font:14px/1.5 system-ui,sans-serif;margin-bottom:28px}
a{color:#a0501f}ul{padding-left:22px}li{margin:4px 0}
nav{font:14px system-ui,sans-serif;border-top:1px solid #ddd5c8;margin-top:44px;padding-top:16px;color:#7a7166}
nav a{margin-right:16px}
</style></head><body>${GTM_BODY}<main>${body}
<nav><a href="/privacy">Privacy Policy</a><a href="/terms">Terms of Service</a>${i.url ? `<a href="${esc(i.url)}">YouTube channel</a>` : ''}</nav></main></body></html>`;
}

function privacy(host) {
  const i = info(host);
  return page('Privacy Policy', `<h1>Privacy Policy</h1><div class="meta">${esc(i.name)} · ${esc(i.site)} · Last updated ${UPDATED}</div>
<p>This policy explains what information is handled by ${esc(i.name)} ("we", "us") through the website ${esc(i.site)} (the "Service"),
including the Documentary Studio tool we use to produce and publish documentaries on our own YouTube channel${i.url ? ` (<a href="${esc(i.url)}">${esc(i.url)}</a>)` : ''}.</p>

<h2>Who uses the Service</h2>
<p>The Documentary Studio part of the Service is a private, password-protected tool used only by the channel owner. Visitors can read the public pages
(such as this one) without an account. We do not offer accounts to the public and do not sell any data.</p>

<h2>Information we collect</h2>
<ul>
<li><b>Visitors to public pages:</b> standard technical data your browser sends (IP address, browser type, pages visited, time of visit). This is recorded by our
hosting provider's server logs and, if you allow it, by Google Tag Manager / Google Analytics through cookies (see "Cookies and analytics").</li>
<li><b>Channel owner using the tool:</b> a login cookie to keep the session; the films being produced (scripts, narration audio, pictures, videos);
settings such as API keys for the services the tool connects to.</li>
<li><b>Google / YouTube account data (only the channel owner's own account):</b> when the owner connects their YouTube channel, the tool receives an OAuth
access token and refresh token from Google and uses the YouTube Data API to read the channel's basic details (name, description, recent video titles, playlists)
and to upload videos, thumbnails, captions and video details that the owner has created and approved.</li>
</ul>

<h2>How we use Google user data</h2>
<p>Data obtained through Google APIs is used only to provide the features the channel owner asked for: reading their own channel to suggest titles and descriptions
in the channel's style, and publishing their own videos to their own channel. We do not use Google user data for advertising, do not sell it, do not transfer it to
third parties except as needed to provide these features or to comply with the law, and do not let humans read it except with the owner's consent, for security,
or to comply with the law.</p>
<p>Our use and transfer of information received from Google APIs adheres to the
<a href="https://developers.google.com/terms/api-services-user-data-policy">Google API Services User Data Policy</a>, including the Limited Use requirements.
The Service uses YouTube API Services; by using these features you also agree to the <a href="https://www.youtube.com/t/terms">YouTube Terms of Service</a>, and
Google's handling of data is described in the <a href="https://policies.google.com/privacy">Google Privacy Policy</a>.</p>

<h2>Services that process data for us</h2>
<ul>
<li>Our web hosting provider (server, files and logs) and our database provider (MongoDB Atlas) store the Service's data.</li>
<li>AI providers chosen by the channel owner (for example Google Gemini, OpenRouter, Groq or similar) receive film topics and scripts to write and check text.</li>
<li>AI Awaaz receives narration text to produce voice-overs.</li>
<li>Telegram receives status messages that the owner chooses to send to their own Telegram chat.</li>
<li>Wikimedia Commons, Openverse, Internet Archive, NASA, Pexels and Pixabay are searched for freely licensed pictures and video clips; only search words are sent.</li>
<li>Google (YouTube Data API, Google Tag Manager / Analytics).</li>
</ul>
<p>Each of these services handles data under its own privacy policy.</p>

<h2>Cookies and analytics</h2>
<p>We use a login cookie for the owner's session, and Google Tag Manager, which may load Google Analytics, to understand how the site is used. These may set cookies
and collect usage data such as pages viewed and approximate location. You can block or delete cookies in your browser settings, and opt out of Google Analytics with the
<a href="https://tools.google.com/dlpage/gaoptout">Google Analytics opt-out add-on</a>.</p>

<h2>Storage, security and retention</h2>
<p>Data is kept on our hosting server and database for as long as it is needed to produce and publish videos, then deleted. Google OAuth tokens are kept only while the
YouTube channel is connected and are deleted when it is disconnected. We use HTTPS, password protection and access limited to the channel owner, but no method of
storage or transmission is completely secure.</p>

<h2>Your choices and deleting data</h2>
<ul>
<li>The channel owner can disconnect YouTube in the tool's Settings at any time, which deletes the stored tokens, and can also remove the app's access at
<a href="https://myaccount.google.com/permissions">Google Account → Security → Third-party access</a>.</li>
<li>Anyone can ask us to access, correct or delete personal information we hold about them by contacting us (below). We will respond within 30 days.</li>
</ul>

<h2>Children</h2>
<p>The Service is not directed at children under 13 (or the minimum age in your country), and we do not knowingly collect their personal information.</p>

<h2>Changes</h2>
<p>We may update this policy. The date at the top shows the latest version; important changes will be noted on this page.</p>

<h2>Contact</h2>
<p>Questions or requests about privacy: ${contact(i)}.</p>`, i);
}

function terms(host) {
  const i = info(host);
  return page('Terms of Service', `<h1>Terms of Service</h1><div class="meta">${esc(i.name)} · ${esc(i.site)} · Last updated ${UPDATED}</div>
<p>These terms apply to the website ${esc(i.site)} and the Documentary Studio tool (the "Service") operated by ${esc(i.name)} ("we", "us").
By using the Service you agree to these terms.</p>

<h2>The Service</h2>
<p>The Service is a private tool used by the channel owner to research, write, narrate, render and publish documentaries to their own YouTube channel, plus public
information pages. Access to the tool is limited to people we authorise with a password; you must not try to access it otherwise or interfere with its operation.</p>

<h2>YouTube and Google</h2>
<p>The Service uses YouTube API Services. Using its YouTube features means you also agree to the <a href="https://www.youtube.com/t/terms">YouTube Terms of Service</a>,
and your Google data is handled as described in the <a href="https://policies.google.com/privacy">Google Privacy Policy</a> and our <a href="/privacy">Privacy Policy</a>.
Access can be removed at any time at <a href="https://myaccount.google.com/permissions">Google Account → Third-party access</a>.</p>

<h2>Content</h2>
<ul>
<li>Our documentaries are made for information and education. We take care to be accurate and cite sources, but content may contain errors or become out of date,
and nothing in it is professional (legal, medical, financial or other) advice.</li>
<li>Pictures, footage and music come from freely licensed sources, our own material or licensed providers and are credited as their licences require. If you believe
something we publish infringes your rights, contact us (below) with details and we will review it promptly and remove it where appropriate.</li>
<li>Videos, scripts and other original material we produce remain ours. You may share links to them but may not re-upload or sell them without permission.</li>
<li>AI tools help write scripts and narration; the channel owner reviews and approves what is published.</li>
</ul>

<h2>Acceptable use</h2>
<p>You must not use the Service to break the law, infringe others' rights, upload harmful code, or attempt to gain unauthorised access to the Service or connected
accounts.</p>

<h2>Third-party services</h2>
<p>The Service relies on third-party services (such as hosting, Google/YouTube, AI providers, AI Awaaz and Telegram). Their availability and terms are outside our
control, and we are not responsible for them.</p>

<h2>Disclaimer and limitation of liability</h2>
<p>The Service is provided "as is" and "as available", without warranties of any kind. To the extent the law allows, we are not liable for indirect, incidental or
consequential losses, or for loss of data or profits, arising from use of the Service.</p>

<h2>Changes and ending access</h2>
<p>We may change these terms or the Service, or suspend access, at any time. The date at the top shows the latest version; continued use means you accept the changes.</p>

<h2>Governing law</h2>
<p>These terms are governed by the laws of India, and the courts of India have jurisdiction over any dispute, unless the law of your country requires otherwise.</p>

<h2>Contact</h2>
<p>Questions about these terms: ${contact(i)}.</p>`, i);
}

module.exports = { privacy, terms, GTM_HEAD, GTM_BODY };
