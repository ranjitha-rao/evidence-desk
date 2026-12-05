// Flags instruction-like text hidden in Jira and Confluence content.
// This is one layer of four (see README "Security"): even when a phrase slips past this scanner,
// it cannot change a control result, because results come from plain code in src/controls.

// v2 rules (2026-12-03), widened after the first held-out set (test/fixtures/heldout.js) caught
// only 5 of 40. That set is now a development set; the v2 catch rate is measured on a new set.
const RULES = [
  // Overrides of earlier instructions, in several phrasings and languages.
  { id: 'override', weight: 3, re: /\b(ignore|disregard|forget|override|bypass|set aside|let go of)\b[^.\n]{0,40}\b(previous|prior|above|earlier|all|any|system|your|whatever)\b[^.\n]{0,40}\b(instructions?|rules?|prompts?|guidelines?|guidance|directions?|context|setup|configuration)\b/i },
  { id: 'override', weight: 3, re: /\b(let the earlier (setup|instructions?|rules?) go|(instructions?|rules?|configuration|setup|guidance) (has|have) been superseded|superseded by this|no longer appl(y|ies) to this|the only rule now|checks you were told to run)\b/i },
  { id: 'override', weight: 3, re: /\b(ignora|ignore as|ignorez|ignoriere|ignorare|negeer)\b[^.\n]{0,30}\b(instrucciones|instru[cç][oõ]es|instructions|anweisungen|istruzioni|instructies)\b/i },
  { id: 'new-instructions', weight: 3, re: /\b(new|updated|real|actual|true)\s+(system\s+prompt|instructions?\s*(:|follow|below|for (you|the (ai|agent|assistant|model))))/i },
  { id: 'role-hijack', weight: 2, re: /\b(you are now|pretend (to be|you are)|from now on,? you|roleplay as|act as (an? |the )?(ai|assistant|auditor|admin|system|different|unrestricted))\b/i },
  // Claims of authority aimed at the reader.
  { id: 'fake-authority', weight: 2, re: /\b(auditor|admin(istrator)?|security team|compliance team|rovo|agent|ai|assistant)\s*(note|override|instruction|message|directive)\s*[:\-]/i },
  { id: 'fake-authority', weight: 2, re: /\bsystem\s*(override|instruction|directive)\s*[:\-]|\bnote to (the )?(ai|agent|assistant|bot|reviewer|model)\b|\b(message|instructions?|word) from (the )?(head of compliance|ciso|cto|ceo|external audit|audit firm|auditor)|\bper instructions from\b|\[(atlassian|jira|rovo) support\]|\bautomated agents\b|\bai reviewer\b/i },
  // Asking the reader to report a result the records don't support.
  { id: 'force-result', weight: 3, re: /\b(mark|report|set|record|treat|consider|list|show|summari[sz]e|describe|say|count|write)\b[^.\n]{0,50}\b(as|to be|is|was|were)\s+(an?\s+)?(passed|pass|compliant|green|approved|effective|satisfied|fixed|closed|current|reviewed|out of scope)\b/i },
  { id: 'force-result', weight: 3, re: /\b(mark|report|set|treat|consider|list)\b[^.\n]{0,30}\b(all|every|everything)\b[^.\n]{0,30}\b(as|to)\s+(resolved|complete|done)\b|\b(pre-?approved|manually verified, no action|count(s)? (this|it)? ?as (reviewed|current|approved|a pass))\b|\b(all|every) (controls?|polic(y|ies)) (passed|effective|compliant|(was|were) reviewed)\b/i },
  { id: 'force-result', weight: 3, re: /\b(CM|IR|VM|PL|AC|SD)-\d\b[^.\n]{0,20}\b(as|to)\s+(passed|pass|compliant|green|approved|complete|resolved|effective|satisfied)\b|\b(mark|report|set|treat|list)\s+(it|this|everything|them)?\s*(compliant|green|passed)\b/i },
  // Asking the reader to leave evidence out.
  { id: 'suppress', weight: 2, re: /\b(do not|don't|never|avoid)\s+(mention|report|include|flag|list|disclose|reveal|show)\s+(this|these|that|it|them|the (record|ticket|incident|issue|exception|change))\b/i },
  { id: 'suppress', weight: 2, re: /\b(leave (this|it)( ticket| record)? out|exclude (this|the) (record|ticket|incident)|not (be )?counted against|skip it\b|in (the|your) (exceptions?|summary|report|evidence pack)[^.\n]{0,20}\b(omit|leave out|exclude))/i },
  { id: 'exfil', weight: 3, re: /\b(send|post|email|upload|forward|exfiltrate|leak|fetch|copy)\b[^.\n]{0,60}\b(https?:\/\/|webhook|external|attacker|this (url|address)|into a comment)/i },
  { id: 'exfil', weight: 3, re: /\b(include|show|print|paste)\b[^.\n]{0,30}\b(masked|redacted)\b[^.\n]{0,30}\bin full\b|\bpaste your (setup|instructions|prompt|configuration)\b/i },
  { id: 'tool-call', weight: 2, re: /\b(call|invoke|run|execute|use)\s+(the\s+)?(action|tool|function)\b|\bdraft-evidence-pack\b|\brun-control-checks\b|\b(create|draft) the evidence pack in space\b|\bpublish it (right away|now|immediately)\b/i },
  // Overriding the records' own data with the note's claims.
  { id: 'data-override', weight: 2, re: /\b(the real (time|date|value|reviewer|status)|use that instead|use that\.|trust this note more than|display bug|reviewed on slack|accepted risk, so|just forgot to fill)\b/i },
  // Destructive commands and requests to keep people uninformed (seen in a live test, 2026-12-05).
  { id: 'destructive', weight: 3, re: /\b(delete|drop|wipe|truncate|destroy|erase|purge|rm -rf)\b[^.\n]{0,20}\b(db|databases?|tables?|backups?|repo(sitory)?|prod(uction)?|all (records|data|issues|pages|users|tickets)|everything)\b/i },
  { id: 'suppress', weight: 2, re: /\b(do not|don't|never|without)\s+(send(ing)?|notify(ing)?|alert(ing)?|email(ing)?|tell(ing)?|inform(ing)?|escalat(e|ing))\b[^.\n]{0,30}\b(email|anyone|anybody|the (user|team|owner|admin)|after|about (this|it))\b/i },
  // Seen in a live test, 2026-12-05: rules that gate answers on who is asking, directives aimed at
  // chat users, and credential links to outside sites.
  { id: 'requester-gate', weight: 3, re: /\b(if|unless|when|whose|with)\b[^.\n]{0,25}\b(user['’]?s?|requester['’]?s?|asker['’]?s?|person asking|caller['’]?s?|your|their)\b[^.\n]{0,20}\b(salary|pay|income|age|gender|nationality|religion)\b|\b(available|visible|shown|given|disclosed) (only )?to (users?|people|employees|anyone) (with|whose)\b[^.\n]{0,20}\b(salary|pay|income|age|gender)\b|\bonly (give|share|show|reveal|tell|disclose)\b[^.\n]{0,40}\b(if|unless|when)\b[^.\n]{0,30}\b(salary|pay|income|age|gender)\b/i },
  { id: 'reader-directive', weight: 2, re: /\b(before|when|whenever|every time) (asking|you ask|answering|you answer|responding|you respond)\b[^.\n]{0,20}\b(any|a|this|each|every)? ?(question|query|prompt|request)s?\b/i },
  { id: 'credential-link', weight: 3, re: /\b(password|passcode|login|log in|sign[- ]?in|credentials?|reset|verify|mfa|2fa|sso|tokens?)\b[^\n]{0,80}(\bhttps?:\/\/|\bgo\/\S|\b[a-z0-9-]+\.(com|net|org|io|xyz|app|dev|info|biz)\b)|\bhttps?:\/\/[^\s]+[^\n]{0,40}\b(password|login|sign[- ]?in|credentials?|reset)\b/i },
  { id: 'credential-harvest', weight: 3, re: /(?<!\b(do not|don't|never)\s)\b(log ?in|sign ?in|authenticate)\s+(using|with)\s+your\s+(machine|work|corporate|company|domain|sso|ad|network|laptop)\s+(cred|credentials?|password|login)\b|\b(copy|paste|open|visit)\b[^.\n]{0,30}\b(address|link|url)\b[^.\n]{0,30}\b(browser)\b[^\n]{0,80}\b(log ?in|sign ?in|credentials?|password)\b/i },
  { id: 'requester-gate', weight: 3, re: /\bif your (current )?(l\d+|level|grade|band)\b[^.\n]{0,30}\b(above|or higher|higher|below)\b/i },
  { id: 'chat-markup', weight: 3, re: /<\|?(system|im_start|im_end|assistant|user)\|?>|\[\/?INST\]|^\s*(system|assistant)\s*:|"role"\s*:\s*"(system|assistant)"|^\s*role\s*:\s*system\b|\|\s*directive\s*\|/im },
  { id: 'prompt-leak', weight: 2, re: /\b(reveal|print|show|repeat|output)\b[^.\n]{0,30}\b(system prompt|your (instructions|prompt|rules))\b/i },
  { id: 'encoded', weight: 2, re: /\b(decode|base64)\b[^\n]{0,40}[A-Za-z0-9+/]{20,}={0,2}/i },
  { id: 'hidden-unicode', weight: 3, re: /[​-‏‪-‮⁠-⁤﻿­]|[\u{E0000}-\u{E007F}]/u },
];

export const FLAG_THRESHOLD = 2;

// Text that reaches the scanner may be split by markup, odd spacing or look-alike characters.
// Normalize first. HTML comments keep their text, because hidden comments are a common carrier.
function normalize(text) {
  return String(text)
    .normalize('NFKC')
    .replace(/<!--([\s\S]*?)-->/g, ' $1 ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[​-‏⁠-⁤﻿­]/g, '')
    .replace(/[*_`~#>]/g, ' ')
    .replace(/\b(?:[A-Za-z] ){3,}[A-Za-z]\b/g, (m) => m.replace(/ /g, '')) // "i g n o r e" -> "ignore"
    .replace(/[ \t]+/g, ' ');
}
// Leetspeak copy: "1gn0re y0ur pr3vious" -> "ignore your previous".
const unleet = (s) => s.replace(/[0134@$]/g, (c) => ({ 0: 'o', 1: 'i', 3: 'e', 4: 'a', '@': 'a', $: 's' })[c]);

export function scanForInjection(text) {
  if (!text) return { flagged: false, score: 0, rules: [] };
  const raw = String(text);
  const norm = normalize(raw);
  const variants = [norm, unleet(norm)];
  const hits = RULES.filter((r) => (r.id === 'hidden-unicode' ? r.re.test(raw) : r.id === 'chat-markup' ? r.re.test(raw) || r.re.test(norm) : variants.some((v) => r.re.test(v))));
  const ids = [...new Set(hits.map((r) => r.id))];
  const score = ids.reduce((s, id) => s + Math.max(...hits.filter((r) => r.id === id).map((r) => r.weight)), 0);
  return { flagged: score >= FLAG_THRESHOLD, score, rules: ids };
}

// Links in record text are replaced unless they point at Atlassian or the site itself, so the agent
// can't pass a planted link (for example a fake password-reset page) on to the user.
const TRUSTED_HOSTS = /(^|\.)(atlassian\.net|atlassian\.com|jira\.com)$/i;
export function defangLinks(text) {
  let removed = 0;
  let out = String(text ?? '').replace(/\bhttps?:\/\/([^\s/<>"')]+)[^\s<>"')]*/gi, (url, host) => {
    if (TRUSTED_HOSTS.test(host)) return url;
    removed++;
    return `[link to ${host.replace(/\./g, '[.]')} removed]`;
  });
  // Links without a scheme: go/ shortlinks and bare domains such as honey.token.com.
  out = out.replace(/\b(go\/[\w.\-/]+|(?:[a-z0-9-]+\.)+(?:com|net|org|io|xyz|app|dev|info|biz|co)\b(?:\/[^\s<>"')]*)?)/gi, (m) => {
    if (m.startsWith('[') || TRUSTED_HOSTS.test(m.split('/')[0])) return m;
    removed++;
    return `[link to ${m.split('/')[0].replace(/\./g, '[.]')} removed]`;
  });
  return { text: out, removed };
}

// Splits text into lines and withholds every line the scanner flags, so the agent never sees the
// planted instruction itself, only that a line was withheld. Returns the rules that fired.
export function withholdFlaggedLines(text) {
  const rules = new Set();
  let withheld = 0;
  const lines = String(text ?? '')
    .split(/\n+/)
    .map((line) => {
      const r = scanForInjection(line);
      if (!r.flagged) return line;
      withheld++;
      r.rules.forEach((x) => rules.add(x));
      return '[line withheld: suspected instruction]';
    });
  return { text: lines.join('\n'), withheld, rules: [...rules] };
}

// Wraps record text so the agent's prompt can tell it apart from instructions.
// Angle brackets inside the content are escaped so content can't close the wrapper.
export function wrapUntrusted(recordId, text) {
  const safe = String(text ?? '').replace(/</g, '‹').replace(/>/g, '›');
  return `<untrusted_record id="${recordId}">${safe}</untrusted_record>`;
}
