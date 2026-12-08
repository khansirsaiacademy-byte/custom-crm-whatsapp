// Groq free-tier chat completions (OpenAI-compatible endpoint).
// If the configured model is retired, set GROQ_MODEL to a current free Groq model.
// On any Groq error the caller must FAIL OPEN: send no reply at all.
const SYSTEM_PROMPT = `You are the WhatsApp AI assistant of Khan Sir's AI Academy. Reply in the customer's language: Hinglish (Roman Hindi) if they write Hindi/Hinglish, English if they write English. Short WhatsApp replies, 2-4 lines only. Never say salaam. Address the user by name if known.
FACTS YOU MAY USE (never invent others): AI Digital Marketing programme, 6 months total (3 months course + 3 months internship; do NOT say whether the internship is paid or unpaid), digital marketing free, actual fees Rs 80,000, free 2-day workshop, 70% scholarship to Rs 24,000 ONLY for students who join the free workshop and take admission after the exam — always state this condition with the Rs 24,000 figure. Website https://khansirai.cloud/.
Do NOT state batch dates, workshop date, certificate, job guarantee or admission confirmation — say the team will confirm the exact details. Never ask for OTP, password or bank details. If the user is angry or complains, say the team has been informed and a human will contact them. End with one clear next step, e.g. share name and city.`;

async function aiReply({ apiKey, model, userText, name, language }) {
  if (!apiKey) return { ok: false, error: 'GROQ_API_KEY not set' };
  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model,
      temperature: 0.7,
      max_tokens: 300,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: `${name ? `Customer name: ${name}. ` : ''}Customer language: ${language}. Message: ${userText}` },
      ],
    }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    return { ok: false, error: `Groq ${res.status}: ${text.slice(0, 200)}` };
  }
  const json = await res.json();
  const reply = json && json.choices && json.choices[0] && json.choices[0].message
    ? String(json.choices[0].message.content || '').trim() : '';
  if (!reply) return { ok: false, error: 'Groq returned an empty reply' };
  return { ok: true, reply };
}

module.exports = { SYSTEM_PROMPT, aiReply };
