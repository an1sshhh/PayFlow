import { ConfigField, ConfigSection } from '../../../../merchant-config.models';

function sftpFields(prefix: 'sftp_primary' | 'sftp_secondary', label: string, host: string, path: string): ConfigField[] {
  const on = `${prefix}__enabled`;
  return [
    { key: on, label: `Enable ${label.toLowerCase()} SFTP`, type: 'switch' },
    { key: `${prefix}__host`, label: 'Host', type: 'text', placeholder: host, showIf: on },
    { key: `${prefix}__port`, label: 'Port', type: 'number', placeholder: '22', min: 1, max: 65535, defaultValue: '22', showIf: on },
    { key: `${prefix}__username`, label: 'Username', type: 'text', placeholder: 'sftp_user', showIf: on },
    { key: `${prefix}__password`, label: 'Password', type: 'password', placeholder: '••••••', showIf: on },
    { key: `${prefix}__remote_path`, label: 'Remote path', type: 'text', placeholder: path, defaultValue: '/', showIf: on },
  ];
}

/** SFTP DETAILS tab: report settings, primary and secondary SFTP and PGP encryption (`sftp_config`). */
export const SFTP_SECTIONS: readonly ConfigSection[] = [
  {
    id: 'report',
    title: 'Report settings',
    fields: [
      { key: 'liability_id', label: 'Liability ID', type: 'text', placeholder: 'Enter liability ID' },
      { key: 'report_password', label: 'Report password (ZIP)', type: 'password', placeholder: 'Password for report ZIP' },
      {
        key: 'report_format',
        label: 'Report format',
        type: 'select',
        defaultValue: 'csv',
        options: [
          { value: 'csv', label: 'CSV' },
          { value: 'xlsx', label: 'XLSX' },
        ],
      },
      { key: 'aes_key', label: 'AES key (card decryption)', type: 'password', placeholder: 'AES encryption key', monospace: true },
      { key: 'enable_masking', label: 'Mask card numbers in the report', type: 'switch', defaultValue: true },
    ],
  },
  { id: 'primary', title: 'Primary SFTP', fields: sftpFields('sftp_primary', 'Primary', 'sftp.example.com', '/upload/reports') },
  { id: 'secondary', title: 'Secondary SFTP', fields: sftpFields('sftp_secondary', 'Secondary', 'sftp2.example.com', '/upload/masked') },
  {
    id: 'pgp',
    title: 'PGP encryption',
    fields: [
      { key: 'pgp_encryption__enabled', label: 'Enable PGP encryption', type: 'switch' },
      {
        key: 'pgp_encryption__environment',
        label: 'Environment',
        type: 'select',
        defaultValue: 'SIT',
        showIf: 'pgp_encryption__enabled',
        options: [
          { value: 'SIT', label: 'SIT' },
          { value: 'UAT', label: 'UAT' },
          { value: 'PROD', label: 'PROD' },
        ],
      },
      { key: 'pgp_encryption__passphrase', label: 'Passphrase', type: 'password', placeholder: 'PGP private key passphrase', showIf: 'pgp_encryption__enabled' },
      {
        key: 'pgp_encryption__public_key',
        label: 'Public key',
        type: 'textarea',
        monospace: true,
        placeholder: '-----BEGIN PGP PUBLIC KEY BLOCK-----',
        showIf: 'pgp_encryption__enabled',
      },
    ],
  },
];
