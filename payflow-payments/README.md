# PayFlow payments

See the [setup and service guide](scripts/README.md) for database setup, seeding and startup.

## Node Version

- node version = 22.16.0
- npm version = 11.4.1

# Generate Encryption Key

- Use Below code to generate 32 bytes encryption key using node's crypto package

```
crypto.randomBytes(32).toString('hex'); // 32 bytes key (256-bit)
```
