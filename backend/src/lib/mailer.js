'use strict';
// Plain-text email through Amazon SES.

function createSesMailer({ from, region = process.env.AWS_REGION || 'us-east-1' }) {
  const { SESv2Client, SendEmailCommand } = require('@aws-sdk/client-sesv2');
  const ses = new SESv2Client({ region });
  return {
    async send({ to, subject, text }) {
      await ses.send(new SendEmailCommand({
        FromEmailAddress: from,
        Destination: { ToAddresses: [to] },
        Content: { Simple: { Subject: { Data: subject, Charset: 'UTF-8' }, Body: { Text: { Data: text, Charset: 'UTF-8' } } } },
      }));
    },
  };
}

/** A stand-in for tests: keeps what would be sent. */
function createMemoryMailer() {
  const sent = [];
  return { sent, async send(message) { sent.push(message); } };
}

module.exports = { createSesMailer, createMemoryMailer };
