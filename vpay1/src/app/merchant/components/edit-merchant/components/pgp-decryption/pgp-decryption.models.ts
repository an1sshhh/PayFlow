import { ConfigField, ConfigSection } from '../../../../merchant-config.models';

function sftp(prefix: 'sourceSftp' | 'destinationSftp', pathLabel: string, pathPlaceholder: string): ConfigField[] {
  return [
    { key: `${prefix}__host`, label: 'Host', type: 'text', placeholder: 'sftp.example.com', required: true },
    { key: `${prefix}__port`, label: 'Port', type: 'number', placeholder: '22', min: 1, max: 65535, defaultValue: '22', required: true },
    { key: `${prefix}__username`, label: 'Username', type: 'text', placeholder: 'username', required: true },
    { key: `${prefix}__password`, label: 'Password', type: 'password', placeholder: 'password', required: true },
    { key: `${prefix}__remotePath`, label: pathLabel, type: 'text', placeholder: pathPlaceholder, defaultValue: '/', required: true, full: true },
  ];
}

/** PGP DECRYPTION tab: read encrypted files from one SFTP, upload the decrypted files to another. */
export const PGP_SECTIONS: readonly ConfigSection[] = [
  {
    id: 'source',
    title: 'Source SFTP',
    description: 'Encrypted files are read from this server.',
    fields: sftp('sourceSftp', 'Remote path (read encrypted files from)', '/home/user/incoming/encrypted'),
  },
  {
    id: 'destination',
    title: 'Destination SFTP',
    description: 'Decrypted files are uploaded to this server.',
    fields: sftp('destinationSftp', 'Remote path (upload decrypted files to)', '/home/user/outgoing/decrypted'),
  },
  {
    id: 'pgp',
    title: 'PGP decryption',
    fields: [
      { key: 'pgpDecryption__passphrase', label: 'Passphrase', type: 'password', placeholder: 'PGP private key passphrase' },
      {
        key: 'pgpDecryption__privateKey',
        label: 'Private key',
        type: 'textarea',
        monospace: true,
        required: true,
        placeholder: '-----BEGIN PGP PRIVATE KEY BLOCK----- ... -----END PGP PRIVATE KEY BLOCK-----',
      },
    ],
  },
];
