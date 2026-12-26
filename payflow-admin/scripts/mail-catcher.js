/**
 * A local mailbox: accepts every email the project sends, prints it and never forwards it.
 * Sign-in codes appear here.
 *
 *   node scripts/mail-catcher.js        # listens on 127.0.0.1:1025
 */
const net = require('node:net');

const PORT = Number(process.env.MAIL_PORT || 1025);

const decodeBody = (raw) => {
	const [head, ...rest] = raw.split('\r\n\r\n');
	const body = rest.join('\n\n');
	const encoding = (/content-transfer-encoding:\s*(\S+)/i.exec(head)?.[1] || '').toLowerCase();
	let text = body;
	if (encoding === 'base64') text = Buffer.from(body, 'base64').toString('utf8');
	if (encoding === 'quoted-printable') {
		const bytes = body
			.replace(/=\r?\n/g, '')
			.replace(/=([0-9A-F]{2})/gi, (_, code) => String.fromCharCode(parseInt(code, 16)));
		text = Buffer.from(bytes, 'latin1').toString('utf8');
	}
	return text
		.replace(/<a [^>]*href="([^"]+)"[^>]*>/gi, '$1 ')
		.replace(/<[^>]+>/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
};

net
	.createServer((socket) => {
		let buffer = '';
		let message = null;
		let recipients = [];
		const reply = (line) => socket.write(`${line}\r\n`);
		const handle = (line) => {
			if (message !== null) {
				if (line !== '.') {
					message.push(line.startsWith('..') ? line.slice(1) : line);
					return;
				}
				const raw = message.join('\r\n');
				const subject = /^subject:\s*(.*)$/im.exec(raw)?.[1] || '';
				process.stdout.write(`\nTo: ${recipients.join(', ')}\nSubject: ${subject}\n${decodeBody(raw)}\n`);
				message = null;
				recipients = [];
				reply('250 OK');
				return;
			}
			const command = line.slice(0, 4).toUpperCase();
			if (command === 'EHLO' || command === 'HELO') reply('250 localhost');
			else if (command === 'RCPT') {
				recipients.push(/<([^>]*)>/.exec(line)?.[1] || line);
				reply('250 OK');
			} else if (command === 'DATA') {
				message = [];
				reply('354 End with .');
			} else if (command === 'QUIT') {
				reply('221 Bye');
				socket.end();
			} else reply('250 OK');
		};
		socket.on('data', (chunk) => {
			buffer += chunk.toString('latin1');
			let end = buffer.indexOf('\r\n');
			while (end !== -1) {
				handle(buffer.slice(0, end));
				buffer = buffer.slice(end + 2);
				end = buffer.indexOf('\r\n');
			}
		});
		socket.on('error', () => socket.destroy());
		reply('220 localhost');
	})
	.listen(PORT, '127.0.0.1', () => process.stdout.write(`Mail catcher on 127.0.0.1:${PORT}\n`));
