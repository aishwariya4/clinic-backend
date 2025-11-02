export async function sendEmail(patientId, subject, text) {
  console.log(`[mail] to patient ${patientId}: ${subject} — ${text}`);
}
