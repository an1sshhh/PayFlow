/* eslint-disable no-console */
'use strict';

const nodemailer = require('nodemailer');
const puppeteer   = require('puppeteer-core');

const orderModel    = require('../models/order_model');
const terminalModel = require('../models/terminals');
const merchantModel = require('../models/merchant');
const SmtpConfig    = require('../models/smtp_config');

// Vepay brand logo (src/assets/images/vepaylogo.svg) inlined as a data URI so it
// renders inside the puppeteer-generated PDF, which has no access to bundled assets.
const VEPAY_LOGO_DATA_URI = 'data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iMTkyIiBoZWlnaHQ9IjEwNCIgdmlld0JveD0iMCAwIDE5MiAxMDQiIGZpbGw9Im5vbmUiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+CjxwYXRoIGQ9Ik0xNzAgODkuNjk1OEMxNjguMSA4OS42OTU4IDE2Ni4yIDg5LjY5NTggMTY0LjQgODkuNjk1OEMxNjQgODkuNjk1OCAxNjMuOCA4OS41OTY0IDE2My42IDg5LjA5OTJDMTYwLjcgODAuNjQ2NCAxNTcuNyA3Mi4yOTMxIDE1NC44IDYzLjg0MDNDMTUzLjggNjEuMTU1MyAxNTIuOSA1OC4zNzA5IDE1MS45IDU1LjY4NTlDMTUxLjcgNTUuMDg5MiAxNTEuNyA1NC44OTAzIDE1Mi41IDU0Ljg5MDNDMTU1LjkgNTQuODkwMyAxNTkuMyA1NC44OTAzIDE2Mi43IDU0Ljg5MDNDMTYzLjMgNTQuODkwMyAxNjMuNSA1NC45ODk3IDE2My43IDU1LjU4NjRDMTY2LjMgNjMuNzQwOCAxNjguOSA3MS45OTQ3IDE3MS41IDgwLjE0OTJDMTcxLjYgODAuNTQ3IDE3MS43IDgwLjg0NTMgMTcyLjMgODAuODQ1M0MxNzIuOSA4MC44NDUzIDE3MyA4MC40NDc1IDE3My4xIDgwLjA0OTdDMTc0LjcgNzMuOTgzNiAxNzYuNCA2Ny45MTc1IDE3OCA2MS44NTE0QzE3OC42IDU5LjY2MzYgMTc5LjIgNTcuNDc1OSAxNzkuOCA1NS4xODg2QzE3OS45IDU0Ljg5MDMgMTgwIDU0LjY5MTQgMTgwLjQgNTQuNjkxNEMxODQuMiA1NC42OTE0IDE4Ny45IDU0LjY5MTQgMTkxLjggNTQuNjkxNEMxOTEuMyA1Ni4yODI1IDE5MC45IDU3Ljg3MzYgMTkwLjQgNTkuMzY1M0MxODcuMyA2OS4zMDk3IDE4NC4zIDc5LjI1NDIgMTgxLjIgODkuMDk5MkMxODAuNCA5MS43ODQyIDE3OS43IDk0LjQ2OTIgMTc4LjYgOTYuOTU1M0MxNzcuNSA5OS40NDE0IDE3Ni4xIDEwMS40MyAxNzMuNCAxMDIuMzI1QzE3Mi4yIDEwMi43MjMgMTcxIDEwMi44MjMgMTY5LjggMTAyLjgyM0MxNjYuMiAxMDIuODIzIDE2Mi43IDEwMi44MjMgMTU5LjEgMTAyLjgyM0MxNTguNiAxMDIuODIzIDE1OC40IDEwMi43MjMgMTU4LjQgMTAyLjEyNkMxNTguNCA5OS41NDA4IDE1OC40IDk2Ljk1NTMgMTU4LjQgOTQuMzY5N0MxNTguNCA5My43NzMxIDE1OC42IDkzLjY3MzYgMTU5LjEgOTMuNjczNkMxNjAuOSA5My42NzM2IDE2Mi44IDkzLjY3MzYgMTY0LjYgOTMuNjczNkMxNjcuOCA5NC4xNzA4IDE2OSA5My4xNzY0IDE3MCA4OS42OTU4WiIgZmlsbD0iIzAxMjU1MyIvPgo8cGF0aCBkPSJNMTA5LjggNjguMDE3NEMxMDguNCA2MC4zNjAyIDEwMi42IDUzLjk5NTcgOTMuMiA1NC42OTE4Qzg5LjcgNTQuODkwNyA4Ni42IDU2LjI4MjkgODQuNSA1OS4zNjU3QzgzLjggNjAuMzYwMiA4My41IDYxLjQ1NDEgODMuMSA2Mi41NDc5QzgyLjkgNjMuMjQ0MSA4Mi4zIDYyLjk0NTcgODEuOSA2Mi44NDYzQzgxLjYgNjIuNzQ2OCA4MS43IDYyLjQ0ODUgODEuOCA2Mi4xNTAyQzgyLjMgNTkuOTYyNCA4Mi44IDU3Ljc3NDYgODMuMyA1NS40ODc0QzgzLjQgNTUuMTg5IDgzLjIgNTQuOTkwMiA4Mi45IDU0Ljk5MDJDNzkuOSA1NC45OTAyIDc2LjkgNTQuOTkwMiA3My45IDU0Ljk5MDJDNzMuNSA1NC45OTAyIDczLjEgNTUuMjg4NSA3My4xIDU1Ljc4NTdDNzMuMSA3MS4zOTg1IDczLjEgODcuMDExMyA3My4xIDEwMi41MjVDNzMuMSAxMDMuMTIxIDczLjIgMTAzLjMyIDc0IDEwMy4yMjFDNzcuMSAxMDMuMDIyIDgwLjEgMTAyLjkyMiA4My4yIDEwMy4yMjFDODQuMSAxMDMuMzIgODQuMyAxMDMuMTIxIDg0LjMgMTAyLjUyNUM4NC4zIDk4LjQ0NzQgODQuMyA5NC4zNzAyIDg0LjMgOTAuMTkzNUM4NC4zIDg5LjI5ODUgODQuMSA4Ny44MDY4IDgzLjggODYuOTExOEM4My4yIDg1LjIyMTMgODIuNCA4My41MzA3IDgxLjYgODEuODQwMkM4Mi45IDgxLjc0MDcgODIuOSA4MS43NDA3IDgzLjQgODIuODM0NkM4NC44IDg1LjgxNzkgODYuOCA4OC4zMDQxIDkwLjIgODkuNDk3NEM5Mi4xIDkwLjA5NDEgOTQgOTAuMTkzNSA5NiA5MC4wOTQxQzEwMS4yIDg5LjU5NjggMTA1LjEgODcuMjEwMiAxMDcuNyA4Mi43MzUyQzExMC4zIDc4LjE2MDcgMTEwLjcgNzMuMTg4NSAxMDkuOCA2OC4wMTc0Wk05OC44IDcyLjg5MDJDOTguNSA3OC42NTc5IDk1LjUgODEuNjQxMyA5MC45IDgxLjM0MjlDODcuOSA4MS4xNDQgODYgNzkuNDUzNSA4NC45IDc2Ljc2ODVDODQuMyA3NS4zNzYzIDg0LjEgNzMuNzg1MiA4NC4xIDcyLjI5MzVDODQuMSA3MC42MDI5IDg0LjQgNjguOTEyNCA4NS4yIDY3LjMyMTNDODYuNSA2NC43MzU3IDg4LjYgNjMuMzQzNSA5MS41IDYzLjM0MzVDOTUuMSA2My4zNDM1IDk3LjYgNjUuMzMyNCA5OC42IDY5LjMxMDJDOTguOCA3MC41MDM1IDk4LjkgNzEuNjk2OCA5OC44IDcyLjg5MDJaIiBmaWxsPSIjMDEyNTUzIi8+CjxwYXRoIGQ9Ik0xNTAuMiA4MS40NDE5QzE1MC4yIDgwLjg0NTIgMTUwLjEgODAuNjQ2MyAxNDkuNCA4MC42NDYzQzE0Ny43IDgwLjY0NjMgMTQ3LjIgODAuMDQ5NyAxNDcuMSA3OC4zNTkxQzE0Ny4xIDc3LjY2MyAxNDcuMSA3Ny4wNjYzIDE0Ny4xIDc2LjM3MDJDMTQ3LjEgNzIuODg5NyAxNDcuMiA2OS41MDg2IDE0NyA2Ni4wMjhDMTQ2LjcgNjEuMjU0NyAxNDQuMiA1Ny45NzMgMTM5LjggNTYuMDgzNUMxMzYuMSA1NC41OTE5IDEzMi4yIDU0LjM5MyAxMjguMyA1NC42OTEzQzEyNS43IDU0Ljg5MDIgMTIzLjEgNTUuNDg2OSAxMjAuNyA1Ni42ODAyQzExNy4yIDU4LjQ3MDIgMTE1IDYxLjE1NTIgMTE0LjQgNjUuMDMzNkMxMTQuMyA2NS41MzA4IDExNC4yIDY1LjkyODUgMTE1IDY1LjkyODVDMTE4LjIgNjYuMDI4IDEyMS4zIDY2LjIyNjkgMTI0LjUgNjYuNDI1OEMxMjQuOSA2Ni40MjU4IDEyNSA2Ni40MjU4IDEyNS4xIDY1LjkyODVDMTI1LjQgNjQuNzM1MiAxMjYuMSA2My43NDA4IDEyNy4yIDYzLjE0NDFDMTI5LjQgNjEuOTUwOCAxMzEuNyA2MS45NTA4IDEzMy45IDYzLjA0NDdDMTM1LjYgNjMuODQwMiAxMzYuMiA2NS4yMzI0IDEzNi4xIDY3LjAyMjRDMTM2LjEgNjcuMzIwOCAxMzYgNjcuNTE5NyAxMzUuNyA2Ny41MTk3QzEzMi42IDY3LjkxNzQgMTI5LjUgNjguMTE2MyAxMjYuNSA2OC43MTNDMTIzLjkgNjkuMjEwMiAxMjEuMyA2OS44MDY5IDExOC45IDcxLjA5OTdDMTE1LjQgNzIuOTg5MSAxMTMuNiA3NS44NzMgMTEzLjYgNzkuNzUxM0MxMTMuNiA4My41MzAyIDExNS4yIDg2LjUxMzYgMTE4LjYgODguMjA0MUMxMjIuNiA5MC4yOTI0IDEyNi45IDkwLjU5MDggMTMxLjIgODkuMjk4QzEzNC42IDg4LjMwMzUgMTM2LjkgODUuODE3NCAxMzguNiA4Mi44MzQxQzEzOSA4Mi4wMzg1IDEzOS41IDgxLjY0MDggMTQwLjQgODEuOTM5MUMxNDAuMSA4Mi44MzQxIDEzOS43IDgzLjcyOTEgMTM5LjQgODQuNjI0MUMxMzguNyA4Ni45MTEzIDEzOS42IDg4LjYwMTkgMTQxLjkgODkuMTk4NkMxNDIuNiA4OS4zOTc0IDE0My4zIDg5LjQ5NjkgMTQ0IDg5LjQ5NjlDMTQ1LjggODkuNDk2OSAxNDcuNyA4OS40OTY5IDE0OS41IDg5LjQ5NjlDMTUwLjEgODkuNDk2OSAxNTAuMiA4OS4yOTggMTUwLjIgODguODAwOEMxNTAuMiA4Ni41MTM1IDE1MC4yIDg0LjAyNzQgMTUwLjIgODEuNDQxOVpNMTMxLjYgODIuMTM4QzEzMC44IDgyLjQzNjMgMTMwIDgyLjUzNTggMTI5LjEgODIuNTM1OEMxMjguNCA4Mi41MzU4IDEyNy42IDgyLjQzNjMgMTI2LjkgODIuMTM4QzEyNS43IDgxLjY0MDggMTI0LjkgODAuNzQ1OCAxMjQuOCA3OS40NTNDMTI0LjcgNzguMDYwOCAxMjUuMiA3Ny4wNjYzIDEyNi40IDc2LjI3MDhDMTI3LjcgNzUuNDc1MiAxMjkuMiA3NS4xNzY5IDEzMC42IDc0Ljk3OEMxMzIuMyA3NC43NzkxIDEzMy45IDc0LjU4MDIgMTM1LjYgNzQuMzgxM0MxMzUuOSA3NC4zODEzIDEzNi4xIDc0LjI4MTkgMTM2LjEgNzQuNjc5N0MxMzYuNCA3OC4xNjAyIDEzNC44IDgxLjE0MzUgMTMxLjYgODIuMTM4WiIgZmlsbD0iIzAxMjU1MyIvPgo8cGF0aCBkPSJNMC40MDAwMjQgNTQuNzkxM0MwLjQwMDAyNCA1NC40OTMgMC42MDAwMjMgNTQuMzkzNiAxLjAwMDAyIDU0LjM5MzZIOS43MDAwMkMxMCA1NC4zOTM2IDEwLjMgNTQuNDkzIDEwLjUgNTQuNTkyNEMxMC43IDU0LjY5MTkgMTAuOCA1NC45OTAyIDExIDU1LjI4ODVMMTUuMiA2OC4xMTY5QzE1LjMgNjguNDE1MiAxNS41IDY4LjYxNDEgMTUuNyA2OC43MTM1QzE1LjkgNjguNzEzNSAxNi4xIDY4LjUxNDcgMTYuMiA2OC4xMTY5TDIwLjUgNTUuMzg4QzIwLjcgNTUuMDg5NyAyMC44IDU0Ljc5MTMgMjEgNTQuNjkxOUMyMS4yIDU0LjU5MjQgMjEuNCA1NC40OTMgMjEuOCA1NC40OTNIMzAuNUMzMC45IDU0LjQ5MyAzMS4xIDU0LjU5MjQgMzEuMSA1NC44OTA4QzMxLjEgNTQuOTkwMiAzMS4xIDU1LjE4OTEgMzEgNTUuMzg4TDE3LjEgODguOTAwOEMxNi44IDg5LjY5NjMgMTYuMiA4OS45OTQ3IDE1LjYgODkuOTk0N0MxNS4xIDg5Ljk5NDcgMTQuNSA4OS42OTYzIDE0LjIgODguOTAwOEwwLjUwMDAyMyA1NS4xODkxQzAuNDAwMDIzIDU1LjA4OTcgMC40MDAwMjQgNTQuODkwOCAwLjQwMDAyNCA1NC43OTEzWk00OS42IDU0LjM5MzZDNDcuMSA1NC4zOTM2IDQ0LjggNTQuNzkxMyA0Mi44IDU1LjQ4NzRDNDAuOCA1Ni4xODM1IDM5LjIgNTcuMTc4IDM3LjkgNTguMjcxOUMzNi42IDU5LjQ2NTIgMzUuNiA2MC44NTc0IDM0LjcgNjIuNDQ4NUMzMy45IDY0LjAzOTcgMzMuMiA2NS43MzAyIDMyLjkgNjcuNDIwOEMzMi42IDY5LjExMTMgMzIuNCA3MS4wMDA4IDMyLjQgNzIuODkwMkMzMi40IDc4LjA2MTMgMzMuOSA4Mi4yMzggMzcgODUuNDIwMkM0MCA4OC41MDMgNDQuMyA5MC4wOTQxIDQ5LjkgOTAuMDk0MUM1My45IDkwLjA5NDEgNTguMiA4OS4xOTkxIDYyLjkgODcuMzA5N0w2MC45IDgwLjU0NzRDNTYuOSA4MS43NDA4IDUzLjUgODIuMjM4IDUwLjYgODIuMjM4QzQ4LjEgODIuMjM4IDQ2LjIgODEuNjQxMyA0NC45IDgwLjY0NjlDNDMuNiA3OS42NTI0IDQyLjggNzcuODYyNCA0Mi41IDc1LjM3NjNMNjQuOSA3NC45Nzg2QzY1LjEgNzMuODg0NyA2NS4yIDcyLjM5MyA2NS4yIDcwLjUwMzZDNjUuMSA1OS43NjM2IDYwIDU0LjM5MzYgNDkuNiA1NC4zOTM2Wk01NC4yIDYzLjM0MzZDNTUuMSA2NC40Mzc0IDU1LjYgNjUuNzMwMiA1NS42IDY3LjQyMDhDNTUuNiA2Ny41MjAyIDU1LjYgNjcuODE4NiA1NS42IDY4LjAxNzRDNTUuNiA2OC4zMTU4IDU1LjYgNjguNTE0NyA1NS42IDY4LjcxMzVMNDIuNCA2OC45MTI0QzQyLjcgNjYuMzI2OSA0My41IDY0LjQzNzQgNDQuOCA2My4zNDM2QzQ2IDYyLjI0OTcgNDcuOCA2MS42NTMgNTAuMSA2MS42NTNDNTEuOSA2MS43NTI0IDUzLjMgNjIuMjQ5NyA1NC4yIDYzLjM0MzZaIiBmaWxsPSJ1cmwoI3BhaW50MF9saW5lYXJfMzc2XzMpIi8+CjxwYXRoIGQ9Ik0xMzMuMSAzNi45OTA1TDE1MS45IDI2LjI1MDVDMTUyLjUgMjUuOTUyMSAxNTIuMiAyNC43NTg4IDE1MS41IDI0Ljc1ODhIMTI2LjRDMTI1LjkgMjQuNzU4OCAxMjUuNiAyNS4yNTYgMTI1LjggMjUuNzUzMkwxMzIuMiAzNi43OTE2QzEzMi40IDM3LjA4OTkgMTMyLjggMzcuMTg5MyAxMzMuMSAzNi45OTA1WiIgZmlsbD0idXJsKCNwYWludDFfbGluZWFyXzM3Nl8zKSIvPgo8cGF0aCBkPSJNMTEyLjcgNDguNzI0NEwxMzEuNyAzNy44ODVDMTMyIDM3LjY4NjEgMTMyLjEgMzcuMjg4MyAxMzEuOSAzNi45OUwxMjUuNSAyNS45NTE3QzEyNS4zIDI1LjU1MzkgMTI0LjYgMjUuNTUzOSAxMjQuNCAyNS45NTE3TDExMS44IDQ3LjgyOTRDMTExLjUgNDguNDI2MSAxMTIuMSA0OS4wMjI4IDExMi43IDQ4LjcyNDRaIiBmaWxsPSJ1cmwoI3BhaW50Ml9saW5lYXJfMzc2XzMpIi8+CjxwYXRoIGQ9Ik0xMzMuMSAxMi4xMjg5TDE1MS45IDIyLjg2ODlDMTUyLjUgMjMuMTY3MiAxNTIuMiAyNC4zNjA1IDE1MS41IDI0LjM2MDVIMTI2LjRDMTI1LjkgMjQuMzYwNSAxMjUuNiAyMy44NjMzIDEyNS44IDIzLjM2NjFMMTMyLjIgMTIuMzI3OEMxMzIuNCAxMi4wMjk0IDEzMi44IDExLjkzIDEzMy4xIDEyLjEyODlaIiBmaWxsPSJ1cmwoI3BhaW50M19saW5lYXJfMzc2XzMpIi8+CjxwYXRoIGQ9Ik0xMTIuNyAwLjM5NDc4MkwxMzEuNyAxMS4yMzQyQzEzMiAxMS40MzMxIDEzMi4xIDExLjgzMDkgMTMxLjkgMTIuMTI5MkwxMjUuNSAyMy4xNjc2QzEyNS4zIDIzLjU2NTMgMTI0LjYgMjMuNTY1MyAxMjQuNCAyMy4xNjc2TDExMS44IDEuMjg5NzhDMTExLjUgMC42OTMxMTcgMTEyLjEgMC4wOTY0NDg4IDExMi43IDAuMzk0NzgyWiIgZmlsbD0idXJsKCNwYWludDRfbGluZWFyXzM3Nl8zKSIvPgo8ZGVmcz4KPGxpbmVhckdyYWRpZW50IGlkPSJwYWludDBfbGluZWFyXzM3Nl8zIiB4MT0iMC4zNzkxMjQiIHkxPSI3Mi4yMTgxIiB4Mj0iNjUuMTI3OCIgeTI9IjcyLjIxODEiIGdyYWRpZW50VW5pdHM9InVzZXJTcGFjZU9uVXNlIj4KPHN0b3Agc3RvcC1jb2xvcj0iIzFFQ0VGQyIvPgo8c3RvcCBvZmZzZXQ9IjEiIHN0b3AtY29sb3I9IiMwMDAwRkMiLz4KPC9saW5lYXJHcmFkaWVudD4KPGxpbmVhckdyYWRpZW50IGlkPSJwYWludDFfbGluZWFyXzM3Nl8zIiB4MT0iMTI5LjUxMSIgeTE9IjMyLjA4NDgiIHgyPSIxNDcuODg2IiB5Mj0iMTkuMjIzNCIgZ3JhZGllbnRVbml0cz0idXNlclNwYWNlT25Vc2UiPgo8c3RvcCBvZmZzZXQ9IjAuMDI4MDA5MSIgc3RvcC1jb2xvcj0iIzAyMEJGQyIvPgo8c3RvcCBvZmZzZXQ9IjAuNzExOCIgc3RvcC1jb2xvcj0iIzFFQ0VGQyIvPgo8L2xpbmVhckdyYWRpZW50Pgo8bGluZWFyR3JhZGllbnQgaWQ9InBhaW50Ml9saW5lYXJfMzc2XzMiIHgxPSIxMjguMzkxIiB5MT0iMzEuNTkyNiIgeDI9IjEwOC4yNjEiIHkyPSI0NC42MzMiIGdyYWRpZW50VW5pdHM9InVzZXJTcGFjZU9uVXNlIj4KPHN0b3Agc3RvcC1jb2xvcj0iIzFFQ0VGQyIvPgo8c3RvcCBvZmZzZXQ9IjEiIHN0b3AtY29sb3I9IiMwMDAwRkMiLz4KPC9saW5lYXJHcmFkaWVudD4KPGxpbmVhckdyYWRpZW50IGlkPSJwYWludDNfbGluZWFyXzM3Nl8zIiB4MT0iMTI5LjUxMSIgeTE9IjE3LjA1OTQiIHgyPSIxNDcuODg2IiB5Mj0iMjkuOTIwNyIgZ3JhZGllbnRVbml0cz0idXNlclNwYWNlT25Vc2UiPgo8c3RvcCBvZmZzZXQ9IjAuMDI4MDA5NCIgc3RvcC1jb2xvcj0iIzAyMEJGQyIvPgo8c3RvcCBvZmZzZXQ9IjAuNzExOCIgc3RvcC1jb2xvcj0iIzFFQ0VGQyIvPgo8L2xpbmVhckdyYWRpZW50Pgo8bGluZWFyR3JhZGllbnQgaWQ9InBhaW50NF9saW5lYXJfMzc2XzMiIHgxPSIxMjguMzkxIiB5MT0iMTcuNTUxNSIgeDI9IjEwOC4yNjEiIHkyPSI0LjUxMTIiIGdyYWRpZW50VW5pdHM9InVzZXJTcGFjZU9uVXNlIj4KPHN0b3Agb2Zmc2V0PSIyLjcxNzE3ZS0wNyIgc3RvcC1jb2xvcj0iIzFFQ0VGQyIvPgo8c3RvcCBvZmZzZXQ9IjEiIHN0b3AtY29sb3I9IiMwMDAwRkMiLz4KPC9saW5lYXJHcmFkaWVudD4KPC9kZWZzPgo8L3N2Zz4K';

const config = require('../config');
// ---------------------------------------------------------------------------
// Helpers (ported from eod-report.component.ts)
// ---------------------------------------------------------------------------

function escapeHtml(value) {
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function formatAmount(value) {
    if (!value) return '0';
    return Number(value).toLocaleString('en-AE', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}

/** Settlement amounts: always two decimal places, so fils are never dropped
 *  and right-aligned currency columns line up. */
function formatMoney(value) {
    return Number(value || 0).toLocaleString('en-AE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatCompactAmount(value) {
    if (!value) return '0';
    if (value >= 1_000_000) {
        const m = value / 1_000_000;
        return (m % 1 === 0 ? m : parseFloat(m.toFixed(2))) + 'M';
    }
    if (value >= 1_000) {
        const k = value / 1_000;
        return (k % 1 === 0 ? k : parseFloat(k.toFixed(1))) + 'K';
    }
    return Number(value).toLocaleString('en-AE', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}

/**
 * POINT_TO_POINT amount rule, shared by every pipeline in this file.
 *
 * The value is derived from the xlspoints join as:
 *     used * destination.point_aed_ratio
 * That product is ALREADY in AED, whereas every other amount on the order is
 * stored in fils and each consumer divides the aggregated figure by 100. The
 * trailing * 100 keeps PtP on that same single output path, so no caller needs
 * a special case.
 *
 * Defined once because this expression previously appeared in three pipelines
 * and the copies drifted out of sync.
 */
const PTP_POINT_VALUE_EXPR = {
    $multiply: [
        { $ifNull: [{ $arrayElemAt: ['$xlsPoints.used', 0] }, 0] },
        { $ifNull: [{ $arrayElemAt: ['$xlsPoints.destination.point_aed_ratio', 0] }, 0] },
        100
    ]
};

/* Report palette. One colour system for the whole report:
 *   - navy/blue  = structure and identity
 *   - a colour   = one payment method, everywhere (bars, donut, chips)
 *   - green/amber = performance, never decoration
 * Red is reserved for client-brand documents, so the severity scale runs
 * green -> amber -> burnt amber instead of green -> amber -> red.          */
const PALETTE = {
    brand:  '#1A5FBE',
    navy:   '#0D1B2A',
    navy2:  '#16293D',
    green:  '#3CB371',
    amber:  '#C77700',
    alert:  '#A8531B',
    steel:  '#5A7391',
    ink:    '#16202E',
    muted:  '#64748B',
    faint:  '#94A3B8',
    line:   '#E2E8F0',
    wash:   '#F5F8FC',
    onNavy: '#9DB2CC',
};

function rateColor(p) {
    // Capture rate: >60% healthy, 50-60% watch, <50% critical
    if (p > 60) return PALETTE.green;
    if (p >= 50) return PALETTE.amber;
    return PALETTE.alert;
}

/** Same scale, lifted so it stays legible on the navy grand-total row. */
function rateColorOnDark(p) {
    if (p > 60) return '#4ECB8B';
    if (p >= 50) return '#E8A33D';
    return '#E07A3F';
}

const PM_LABELS = {
    'CARD':           'Cash',
    'Points + CARD':  'Cash+Points',
    'Points':         'Points',
    'EMI':            'EMI',
    'POINT_TO_POINT': 'Point to Point',
    'Unknown':        'Dropped',
};

const PM_COLORS = {
    'CARD':           '#1A5FBE',
    'Points + CARD':  '#3CB371',
    'Points':         '#6F5AD1',
    'EMI':            '#C77700',
    'POINT_TO_POINT': '#0E8AA3',
    'Dropped':        '#94A3B8',
};

// Payment types excluded from the SUCCESS PAYMENTS BREAKDOWN donut. 'Unknown'
// (labelled "Created") is a catch-all bucket, not a settled payment method, so it
// is not meaningful in a share-of-captured chart.
const DONUT_EXCLUDED_TYPES = new Set(['Unknown']);

function pmLabel(pt) { return PM_LABELS[pt] ?? pt; }
function pmColor(pt) { return PM_COLORS[pt] ?? '#9ca3af'; }

// ---------------------------------------------------------------------------
// Grand total computation (ported from computeGrandTotal())
// ---------------------------------------------------------------------------

function computeGrandTotal(rows) {
    if (!rows.length) return null;
    const gt = {
        terminal_name:       'GRAND TOTAL',
        cashAmount: 0, cashTxn: 0, cashCapAmount: 0, cashCapTxn: 0, cashRefundAmount: 0, cashRefundTxn: 0,
        cashPtsAmount: 0, cashPtsTxn: 0, cashPtsCapAmount: 0, cashPtsCapTxn: 0, cashPtsRefundAmount: 0, cashPtsRefundTxn: 0,
        pointsAmount: 0, pointsTxn: 0, pointsCapAmount: 0, pointsCapTxn: 0, pointsRefundAmount: 0, pointsRefundTxn: 0,
        emiAmount: 0, emiTxn: 0, emiCapAmount: 0, emiCapTxn: 0, emiRefundAmount: 0, emiRefundTxn: 0,
        ptpAmount: 0, ptpTxn: 0, ptpCapAmount: 0, ptpCapTxn: 0,
        totalAmount: 0, capturedAmount: 0, successPercent: 0, totalTxn: 0, capturedTxn: 0,
    };
    for (const r of rows) {
        gt.cashAmount          += r.cashAmount;
        gt.cashTxn             += r.cashTxn;
        gt.cashCapAmount       += r.cashCapAmount || 0;
        gt.cashCapTxn          += r.cashCapTxn || 0;
        gt.cashRefundAmount    += r.cashRefundAmount;
        gt.cashRefundTxn       += r.cashRefundTxn;
        gt.cashPtsAmount       += r.cashPtsAmount;
        gt.cashPtsTxn          += r.cashPtsTxn;
        gt.cashPtsCapAmount    += r.cashPtsCapAmount || 0;
        gt.cashPtsCapTxn       += r.cashPtsCapTxn || 0;
        gt.cashPtsRefundAmount += r.cashPtsRefundAmount;
        gt.cashPtsRefundTxn    += r.cashPtsRefundTxn;
        gt.pointsAmount        += r.pointsAmount;
        gt.pointsTxn           += r.pointsTxn;
        gt.pointsCapAmount     += r.pointsCapAmount || 0;
        gt.pointsCapTxn        += r.pointsCapTxn || 0;
        gt.pointsRefundAmount  += r.pointsRefundAmount;
        gt.pointsRefundTxn     += r.pointsRefundTxn;
        gt.emiAmount           += r.emiAmount;
        gt.emiTxn              += r.emiTxn;
        gt.emiCapAmount        += r.emiCapAmount || 0;
        gt.emiCapTxn           += r.emiCapTxn || 0;
        gt.emiRefundAmount     += r.emiRefundAmount;
        gt.emiRefundTxn        += r.emiRefundTxn;
        gt.ptpAmount           += r.ptpAmount;
        gt.ptpTxn              += r.ptpTxn;
        gt.ptpCapAmount        += r.ptpCapAmount || 0;
        gt.ptpCapTxn           += r.ptpCapTxn || 0;
        gt.totalAmount         += r.totalAmount;
        gt.capturedAmount      += r.capturedAmount;
        gt.totalTxn            += r.totalTxn;
        gt.capturedTxn         += r.capturedTxn;
    }
    gt.successPercent = gt.totalTxn > 0 ? +((gt.capturedTxn / gt.totalTxn) * 100).toFixed(1) : 0;
    return gt;
}

// ---------------------------------------------------------------------------
// Data aggregation (mirrored from server/services/eod_report.js)
// ---------------------------------------------------------------------------

async function getEodData(startDate, endDate, mid) {
    // Resolve merchant
    const merchant = await merchantModel.findOne({ mid }).lean();
    if (!merchant) throw new Error(`Merchant not found for MID: ${mid}`);

    const merchantId = merchant._id.toString();

    // Per-terminal aggregation
    const pipeline = [
        { $match: { createdAt: { $gte: startDate, $lte: endDate }, 'merchant.mid': mid } },
        // Join xlspoints so POINT_TO_POINT amount comes from xlspoints.pointValue (by orderId = order._id)
        {
            $lookup: {
                from: 'xlspoints',
                localField: '_id',
                foreignField: 'orderId',
                as: 'xlsPoints'
            }
        },
        {
            $addFields: {
                ptpPointValue: PTP_POINT_VALUE_EXPR
            }
        },
        {
            $group: {
                _id: '$api_key',
                cashAmount:          { $sum: { $cond: [{ $eq: ['$payment_type', 'CARD'] }, '$amount', 0] } },
                cashTxn:             { $sum: { $cond: [{ $eq: ['$payment_type', 'CARD'] }, 1, 0] } },
                // Captured-only per-method txn + amount (Payments Breakdown shows captured only)
                cashCapAmount:       { $sum: { $cond: [{ $and: [{ $eq: ['$payment_type', 'CARD'] }, { $eq: ['$status', 'CAPTURED'] }] }, '$amount', 0] } },
                cashCapTxn:          { $sum: { $cond: [{ $and: [{ $eq: ['$payment_type', 'CARD'] }, { $eq: ['$status', 'CAPTURED'] }] }, 1, 0] } },
                cashRefundAmount:    { $sum: { $cond: [{ $and: [{ $eq: ['$payment_type', 'CARD'] }, { $in: ['$status', ['REFUNDED', 'PARTIAL_REFUNDED']] }] }, '$refunded_amount', 0] } },
                cashRefundTxn:       { $sum: { $cond: [{ $and: [{ $eq: ['$payment_type', 'CARD'] }, { $in: ['$status', ['REFUNDED', 'PARTIAL_REFUNDED']] }] }, 1, 0] } },
                cashPtsAmount:       { $sum: { $cond: [{ $eq: ['$payment_type', 'Points + CARD'] }, { $cond: [{ $gt: ['$prev_amount', 0] }, '$prev_amount', '$amount'] }, 0] } },
                cashPtsTxn:          { $sum: { $cond: [{ $eq: ['$payment_type', 'Points + CARD'] }, 1, 0] } },
                cashPtsCapAmount:    { $sum: { $cond: [{ $and: [{ $eq: ['$payment_type', 'Points + CARD'] }, { $eq: ['$status', 'CAPTURED'] }] }, { $cond: [{ $gt: ['$prev_amount', 0] }, '$prev_amount', '$amount'] }, 0] } },
                cashPtsCapTxn:       { $sum: { $cond: [{ $and: [{ $eq: ['$payment_type', 'Points + CARD'] }, { $eq: ['$status', 'CAPTURED'] }] }, 1, 0] } },
                cashPtsRefundAmount: { $sum: { $cond: [{ $and: [{ $eq: ['$payment_type', 'Points + CARD'] }, { $in: ['$status', ['REFUNDED', 'PARTIAL_REFUNDED']] }] }, '$refunded_amount', 0] } },
                cashPtsRefundTxn:    { $sum: { $cond: [{ $and: [{ $eq: ['$payment_type', 'Points + CARD'] }, { $in: ['$status', ['REFUNDED', 'PARTIAL_REFUNDED']] }] }, 1, 0] } },
                pointsAmount:        { $sum: { $cond: [{ $eq: ['$payment_type', 'Points'] }, { $cond: [{ $gt: ['$prev_amount', 0] }, '$prev_amount', '$amount'] }, 0] } },
                pointsTxn:           { $sum: { $cond: [{ $eq: ['$payment_type', 'Points'] }, 1, 0] } },
                pointsCapAmount:     { $sum: { $cond: [{ $and: [{ $eq: ['$payment_type', 'Points'] }, { $eq: ['$status', 'CAPTURED'] }] }, { $cond: [{ $gt: ['$prev_amount', 0] }, '$prev_amount', '$amount'] }, 0] } },
                pointsCapTxn:        { $sum: { $cond: [{ $and: [{ $eq: ['$payment_type', 'Points'] }, { $eq: ['$status', 'CAPTURED'] }] }, 1, 0] } },
                pointsRefundAmount:  { $sum: { $cond: [{ $and: [{ $eq: ['$payment_type', 'Points'] }, { $in: ['$status', ['REFUNDED', 'PARTIAL_REFUNDED']] }] }, '$refunded_amount', 0] } },
                pointsRefundTxn:     { $sum: { $cond: [{ $and: [{ $eq: ['$payment_type', 'Points'] }, { $in: ['$status', ['REFUNDED', 'PARTIAL_REFUNDED']] }] }, 1, 0] } },
                emiAmount:           { $sum: { $cond: [{ $eq: ['$payment_type', 'EMI'] }, '$amount', 0] } },
                emiTxn:              { $sum: { $cond: [{ $eq: ['$payment_type', 'EMI'] }, 1, 0] } },
                emiCapAmount:        { $sum: { $cond: [{ $and: [{ $eq: ['$payment_type', 'EMI'] }, { $eq: ['$status', 'CAPTURED'] }] }, '$amount', 0] } },
                emiCapTxn:           { $sum: { $cond: [{ $and: [{ $eq: ['$payment_type', 'EMI'] }, { $eq: ['$status', 'CAPTURED'] }] }, 1, 0] } },
                emiRefundAmount:     { $sum: { $cond: [{ $and: [{ $eq: ['$payment_type', 'EMI'] }, { $in: ['$status', ['REFUNDED', 'PARTIAL_REFUNDED']] }] }, '$refunded_amount', 0] } },
                emiRefundTxn:        { $sum: { $cond: [{ $and: [{ $eq: ['$payment_type', 'EMI'] }, { $in: ['$status', ['REFUNDED', 'PARTIAL_REFUNDED']] }] }, 1, 0] } },
                ptpAmount:           { $sum: { $cond: [{ $eq: ['$payment_type', 'POINT_TO_POINT'] }, '$ptpPointValue', 0] } },
                ptpTxn:              { $sum: { $cond: [{ $eq: ['$payment_type', 'POINT_TO_POINT'] }, 1, 0] } },
                ptpCapAmount:        { $sum: { $cond: [{ $and: [{ $eq: ['$payment_type', 'POINT_TO_POINT'] }, { $eq: ['$status', 'CAPTURED'] }] }, '$ptpPointValue', 0] } },
                ptpCapTxn:           { $sum: { $cond: [{ $and: [{ $eq: ['$payment_type', 'POINT_TO_POINT'] }, { $eq: ['$status', 'CAPTURED'] }] }, 1, 0] } },
                totalTxn:            { $sum: 1 },
                capturedTxn:         { $sum: { $cond: [{ $eq: ['$status', 'CAPTURED'] }, 1, 0] } },
                // Captured total for the terminal card. The POINT_TO_POINT branch is
                // required: without it PtP falls through to '$amount' (the stale value on
                // the order) instead of the recalculated xlspoints.pointValue, so the
                // card's AED Captured disagreed with ptpCapAmount and with totalAmount.
                capturedAmount:      {
                    $sum: {
                        $cond: [
                            { $eq: ['$status', 'CAPTURED'] },
                            {
                                $cond: [
                                    { $in: ['$payment_type', ['Points + CARD', 'Points']] },
                                    { $cond: [{ $gt: ['$prev_amount', 0] }, '$prev_amount', '$amount'] },
                                    { $cond: [{ $eq: ['$payment_type', 'POINT_TO_POINT'] }, '$ptpPointValue', '$amount'] },
                                ],
                            },
                            0,
                        ],
                    },
                },
            },
        },
    ];

    const groupedData = await orderModel.aggregate(pipeline);

    const NULL_KEY  = '__unassigned__';
    const txnMap    = {};
    groupedData.forEach(d => { txnMap[d._id ?? NULL_KEY] = d; });

    const allTerminals = await terminalModel.find({ merchant: merchantId }, { api_key: 1, name: 1 }).lean();
    const coveredApiKeys = new Set(allTerminals.map(t => t.api_key).filter(Boolean));

    const rows = allTerminals.map(t => {
        const d = txnMap[t.api_key] || {};
        const totalAmount    = ((d.cashAmount || 0) + (d.cashPtsAmount || 0) + (d.pointsAmount || 0) + (d.emiAmount || 0) + (d.ptpAmount || 0)) / 100;
        const successPercent = (d.totalTxn || 0) > 0 ? +((d.capturedTxn / d.totalTxn) * 100).toFixed(1) : 0;
        return {
            api_key:             t.api_key || '',
            terminal_name:       t.name || t.api_key || 'Unknown',
            cashAmount:          (d.cashAmount          || 0) / 100,
            cashTxn:             d.cashTxn             || 0,
            cashCapAmount:       (d.cashCapAmount        || 0) / 100,
            cashCapTxn:          d.cashCapTxn           || 0,
            cashRefundAmount:    (d.cashRefundAmount     || 0) / 100,
            cashRefundTxn:       d.cashRefundTxn        || 0,
            cashPtsAmount:       (d.cashPtsAmount        || 0) / 100,
            cashPtsTxn:          d.cashPtsTxn           || 0,
            cashPtsCapAmount:    (d.cashPtsCapAmount     || 0) / 100,
            cashPtsCapTxn:       d.cashPtsCapTxn        || 0,
            cashPtsRefundAmount: (d.cashPtsRefundAmount  || 0) / 100,
            cashPtsRefundTxn:    d.cashPtsRefundTxn     || 0,
            pointsAmount:        (d.pointsAmount         || 0) / 100,
            pointsTxn:           d.pointsTxn            || 0,
            pointsCapAmount:     (d.pointsCapAmount      || 0) / 100,
            pointsCapTxn:        d.pointsCapTxn         || 0,
            pointsRefundAmount:  (d.pointsRefundAmount   || 0) / 100,
            pointsRefundTxn:     d.pointsRefundTxn      || 0,
            emiAmount:           (d.emiAmount            || 0) / 100,
            emiTxn:              d.emiTxn               || 0,
            emiCapAmount:        (d.emiCapAmount         || 0) / 100,
            emiCapTxn:           d.emiCapTxn            || 0,
            emiRefundAmount:     (d.emiRefundAmount       || 0) / 100,
            emiRefundTxn:        d.emiRefundTxn          || 0,
            ptpAmount:           (d.ptpAmount            || 0) / 100,
            ptpTxn:              d.ptpTxn               || 0,
            ptpCapAmount:        (d.ptpCapAmount         || 0) / 100,
            ptpCapTxn:           d.ptpCapTxn            || 0,
            totalAmount,
            capturedAmount:      (d.capturedAmount       || 0) / 100,
            successPercent,
            totalTxn:            d.totalTxn             || 0,
            capturedTxn:         d.capturedTxn          || 0,
        };
    });

    // Unassigned (orphaned api_key / null api_key orders)
    const unassignedEntries = groupedData.filter(d => !coveredApiKeys.has(d._id));
    if (unassignedEntries.length > 0) {
        const sum = field => unassignedEntries.reduce((acc, d) => acc + (d[field] || 0), 0);
        const uTotalTxn   = sum('totalTxn');
        const uCaptured   = sum('capturedTxn');
        rows.push({
            api_key:             '',
            terminal_name:       'Unassigned',
            cashAmount:          sum('cashAmount')          / 100,
            cashTxn:             sum('cashTxn'),
            cashCapAmount:       sum('cashCapAmount')       / 100,
            cashCapTxn:          sum('cashCapTxn'),
            cashRefundAmount:    sum('cashRefundAmount')    / 100,
            cashRefundTxn:       sum('cashRefundTxn'),
            cashPtsAmount:       sum('cashPtsAmount')       / 100,
            cashPtsTxn:          sum('cashPtsTxn'),
            cashPtsCapAmount:    sum('cashPtsCapAmount')    / 100,
            cashPtsCapTxn:       sum('cashPtsCapTxn'),
            cashPtsRefundAmount: sum('cashPtsRefundAmount') / 100,
            cashPtsRefundTxn:    sum('cashPtsRefundTxn'),
            pointsAmount:        sum('pointsAmount')        / 100,
            pointsTxn:           sum('pointsTxn'),
            pointsCapAmount:     sum('pointsCapAmount')     / 100,
            pointsCapTxn:        sum('pointsCapTxn'),
            pointsRefundAmount:  sum('pointsRefundAmount')  / 100,
            pointsRefundTxn:     sum('pointsRefundTxn'),
            emiAmount:           sum('emiAmount')           / 100,
            emiTxn:              sum('emiTxn'),
            emiCapAmount:        sum('emiCapAmount')        / 100,
            emiCapTxn:           sum('emiCapTxn'),
            emiRefundAmount:     sum('emiRefundAmount')     / 100,
            emiRefundTxn:        sum('emiRefundTxn'),
            ptpAmount:           sum('ptpAmount')           / 100,
            ptpTxn:              sum('ptpTxn'),
            ptpCapAmount:        sum('ptpCapAmount')        / 100,
            ptpCapTxn:           sum('ptpCapTxn'),
            totalAmount:         (sum('cashAmount') + sum('cashPtsAmount') + sum('pointsAmount') + sum('emiAmount') + sum('ptpAmount')) / 100,
            capturedAmount:      sum('capturedAmount') / 100,
            successPercent:      uTotalTxn > 0 ? +((uCaptured / uTotalTxn) * 100).toFixed(1) : 0,
            totalTxn:            uTotalTxn,
            capturedTxn:         uCaptured,
        });
    }

    // Summary cards
    // The xlspoints lookup is required here too: without it POINT_TO_POINT orders
    // fall through to '$amount' (which is 0 for PtP) and both Total Amount and
    // Captured Total Amount come out short. effAmount mirrors the per-terminal and
    // per-payment-method pipelines so all three agree on the same figure.
    const cardStats = await orderModel.aggregate([
        { $match: { createdAt: { $gte: startDate, $lte: endDate }, 'merchant.mid': mid } },
        {
            $lookup: {
                from: 'xlspoints',
                localField: '_id',
                foreignField: 'orderId',
                as: 'xlsPoints'
            }
        },
        {
            $addFields: {
                // pointValue is in AED; multiply by 100 so the later /100 division yields AED.
                ptpPointValue: PTP_POINT_VALUE_EXPR
            }
        },
        {
            $addFields: {
                effAmount: {
                    $cond: [
                        { $in: ['$payment_type', ['Points + CARD', 'Points']] },
                        { $cond: [{ $gt: ['$prev_amount', 0] }, '$prev_amount', '$amount'] },
                        { $cond: [{ $eq: ['$payment_type', 'POINT_TO_POINT'] }, '$ptpPointValue', '$amount'] },
                    ],
                },
            },
        },
        {
            $group: {
                _id: null,
                totalAmount:    { $sum: '$effAmount' },
                capturedAmount: { $sum: { $cond: [{ $eq: ['$status', 'CAPTURED'] }, '$effAmount', 0] } },
                totalTxn:    { $sum: 1 },
                capturedTxn: { $sum: { $cond: [{ $eq: ['$status', 'CAPTURED'] }, 1, 0] } },
                droppedTxn:  { $sum: { $cond: [{ $eq: ['$status', 'DROPED'] }, 1, 0] } },
                refundedTxn: { $sum: { $cond: [{ $in: ['$status', ['REFUNDED', 'PARTIAL_REFUNDED']] }, 1, 0] } },
            },
        },
    ]);
    const s = cardStats[0] || { totalAmount: 0, capturedAmount: 0, totalTxn: 0, capturedTxn: 0, droppedTxn: 0, refundedTxn: 0 };

    // Per-payment-method breakdown
    // Join xlspoints so POINT_TO_POINT amount comes from xlspoints.pointValue
    // (by orderId = order._id), matching the per-terminal pipeline. The
    // effAmount field resolves each payment type to its correct display amount.
    const pmStats = await orderModel.aggregate([
        { $match: { createdAt: { $gte: startDate, $lte: endDate }, 'merchant.mid': mid } },
        {
            $lookup: {
                from: 'xlspoints',
                localField: '_id',
                foreignField: 'orderId',
                as: 'xlsPoints'
            }
        },
        {
            $addFields: {
                // pointValue is in AED; multiply by 100 so the later /100 division yields AED.
                ptpPointValue: PTP_POINT_VALUE_EXPR
            }
        },
        {
            $addFields: {
                // Effective amount per payment type:
                //  - Points + CARD / Points → prev_amount (fallback amount)
                //  - POINT_TO_POINT          → xlspoints.pointValue (ptpPointValue)
                //  - everything else         → amount
                effAmount: {
                    $cond: [
                        { $in: ['$payment_type', ['Points + CARD', 'Points']] },
                        { $cond: [{ $gt: ['$prev_amount', 0] }, '$prev_amount', '$amount'] },
                        { $cond: [{ $eq: ['$payment_type', 'POINT_TO_POINT'] }, '$ptpPointValue', '$amount'] },
                    ],
                },
            },
        },
        {
            $group: {
                _id:         '$payment_type',
                totalTxn:    { $sum: 1 },
                capturedTxn: { $sum: { $cond: [{ $eq: ['$status', 'CAPTURED'] }, 1, 0] } },
                totalAmount: { $sum: '$effAmount' },
                capturedAmount: {
                    $sum: { $cond: [{ $eq: ['$status', 'CAPTURED'] }, '$effAmount', 0] },
                },
            },
        },
    ]);

    const pmOrder    = ['CARD', 'Points + CARD', 'Points', 'EMI', 'POINT_TO_POINT'];
    const knownTypes = new Set(pmOrder);
    const pmMap      = {};
    pmStats.forEach(p => { if (p._id) pmMap[p._id] = p; });

    const paymentMethods = pmOrder.map(pt => {
        const p = pmMap[pt] || { totalTxn: 0, capturedTxn: 0, totalAmount: 0, capturedAmount: 0 };
        return {
            payment_type:   pt,
            totalTxn:       p.totalTxn       || 0,
            capturedTxn:    p.capturedTxn    || 0,
            totalAmount:    (p.totalAmount    || 0) / 100,
            capturedAmount: (p.capturedAmount || 0) / 100,
            captureRate:    p.totalTxn > 0 ? +((p.capturedTxn / p.totalTxn) * 100).toFixed(1) : 0,
        };
    });

    const unknownEntries = pmStats.filter(p => !knownTypes.has(p._id));
    if (unknownEntries.length > 0) {
        const sumPm    = f => unknownEntries.reduce((a, p) => a + (p[f] || 0), 0);
        const uTotalTxn = sumPm('totalTxn');
        paymentMethods.push({
            payment_type:   'Unknown',
            totalTxn:       uTotalTxn,
            capturedTxn:    sumPm('capturedTxn'),
            totalAmount:    sumPm('totalAmount')    / 100,
            capturedAmount: sumPm('capturedAmount') / 100,
            captureRate:    uTotalTxn > 0 ? +((sumPm('capturedTxn') / uTotalTxn) * 100).toFixed(1) : 0,
        });
    }

    // Captured amount now comes from the same cardStats pipeline (which includes the
    // xlspoints lookup), so there is a single source of truth and one fewer round-trip.
    const capturedAmount = (s.capturedAmount || 0) / 100;

    // Compute total refunded amount from per-terminal rows
    const refundedAmount = rows.reduce((sum, r) => sum + (r.cashRefundAmount || 0) + (r.cashPtsRefundAmount || 0) + (r.pointsRefundAmount || 0) + (r.emiRefundAmount || 0), 0);

    const cards = {
        totalAmount:     (s.totalAmount || 0) / 100,
        capturedAmount,
        capturedTxn:     s.capturedTxn     || 0,
        successPercent:  s.totalTxn > 0 ? +((s.capturedTxn / s.totalTxn) * 100).toFixed(1) : 0,
        droppedTxn:      s.droppedTxn      || 0,
        droppedPercent:  s.totalTxn > 0 ? +((s.droppedTxn  / s.totalTxn) * 100).toFixed(1) : 0,
        refundedTxn:     s.refundedTxn     || 0,
        refundedAmount,
        refundedPercent: s.totalTxn > 0 ? +((s.refundedTxn / s.totalTxn) * 100).toFixed(1) : 0,
        totalTxn:        s.totalTxn        || 0,
    };

    return { cards, rows, paymentMethods };
}

// ---------------------------------------------------------------------------
// HTML generation (ported from eod-report.component.ts downloadPdf())
// ---------------------------------------------------------------------------

const REPORT_TITLES = {
    daily:   'ENBD End-of-Day Settlement Report',
    weekly:  'ENBD Weekly Settlement Report',
    monthly: 'ENBD Monthly Settlement Report',
};

const REPORT_PERIOD_LABELS = {
    daily:   'Daily settlement cycle',
    weekly:  'Weekly settlement cycle',
    monthly: 'Monthly settlement cycle',
};

const REPORT_TOPIC_CODE = { daily: 'EOD', weekly: 'WKY', monthly: 'MTH' };

/** Document reference - VTL-[DEPT]-[TOPIC]-[YEAR]-[SEQ] */
function buildReportRef(reportType, dateRange) {
    const [y, m, d] = String(dateRange).slice(0, 10).split('-');
    return `VTL-OPS-${REPORT_TOPIC_CODE[reportType] || 'RPT'}-${y || '----'}-${(m || '--') + (d || '--')}`;
}

function generatedStamp() {
    return new Date().toLocaleString('en-GB', {
        timeZone: 'Asia/Dubai',
        day: '2-digit', month: 'short', year: 'numeric',
        hour: '2-digit', minute: '2-digit', hour12: false,
    }) + ' GST';
}

/* Every terminal lists all five payment methods, so a long list has to buy its
   space back somewhere: dense mode tightens rows, type and chip spacing rather
   than dropping any of the figures, keeping the report inside the one-page clip. */
const DENSE_ROW_THRESHOLD = 9;

const DENSE_MODE_CSS = `
    .trow        { padding: 6px 12px; }
    .t-name      { font-size: 21px; }
    .t-val       { font-size: 23px; }
    .mix-wrap    { margin-top: 4px; }
    .mix-bar     { height: 11px; }
    .mix-chips   { gap: 4px 12px; margin-top: 4px; }
    .mix-chip    { font-size: 14px; }
    .mix-chip small { font-size: 12px; }
    .col-side    { width: 23%; }
    .donut-svg   { width: 156px; height: 156px; }
  `;

const ROOMY_MODE_CSS = `
    .trow        { padding: 9px 14px; }
    .col-side    { width: 26%; }
    .donut-svg   { width: 196px; height: 196px; }
    .pm-list     { gap: 16px; }
  `;

function generateHtml(data, reportType, dateRange) {
    const { cards, rows, paymentMethods } = data;

    const grandTotal  = computeGrandTotal(rows);
    const title       = REPORT_TITLES[reportType] || 'Settlement Report';
    const periodLabel = REPORT_PERIOD_LABELS[reportType] || 'Settlement cycle';
    const reportRef   = buildReportRef(reportType, dateRange);
    const fmt         = formatMoney;
    const esc         = escapeHtml;
    const int         = n => Number(n || 0).toLocaleString('en-AE');

    const activeCount = rows.filter(r => r.totalTxn > 0).length;
    const dense       = rows.length > DENSE_ROW_THRESHOLD;

    // ---- Captured payment mix for one terminal -------------------------------
    // Colour carries the payment method everywhere in this report, so the stacked
    // bar, the donut and the legend all read off the same PM_COLORS map.
    const MIX_METHODS = [
        { key: 'CARD',           txnField: 'cashCapTxn',    amtField: 'cashCapAmount' },
        { key: 'Points + CARD',  txnField: 'cashPtsCapTxn', amtField: 'cashPtsCapAmount' },
        { key: 'Points',         txnField: 'pointsCapTxn',  amtField: 'pointsCapAmount' },
        { key: 'EMI',            txnField: 'emiCapTxn',     amtField: 'emiCapAmount' },
        { key: 'POINT_TO_POINT', txnField: 'ptpCapTxn',     amtField: 'ptpCapAmount' },
    ];

    function buildMixHtml(r, onDark) {
        // Every payment method is listed on every terminal, including the ones
        // that captured nothing, so the row reads as a complete ledger rather
        // than a variable-length list.
        const methods = MIX_METHODS.map(m => ({ key: m.key, txn: r[m.txnField] || 0, amt: r[m.amtField] || 0 }));
        const total   = methods.reduce((a, m) => a + m.txn, 0);
        const share   = m => (total > 0 ? (m.txn / total) * 100 : 0);

        // A zero-share method has no drawable width, so the bar carries only the
        // methods that captured; the chips below carry the full list.
        const segs = methods.filter(m => m.txn > 0).map(m => {
            const pct = share(m);
            return `<span class="mix-seg" style="width:${pct}%;background:${pmColor(m.key)}">${
                pct >= 14 ? `<span class="mix-seg-pct">${pct.toFixed(0)}%</span>` : ''}</span>`;
        }).join('');

        const chips = methods.map(m => `
            <span class="mix-chip">
              <i style="background:${pmColor(m.key)}"></i>
              <b>${esc(pmLabel(m.key))}</b>
              <span class="mix-chip-pct">${share(m).toFixed(1)}%</span>
              <small>${int(m.txn)} txn &middot; AED ${esc(fmt(m.amt))}</small>
            </span>`).join('');

        return `<div class="mix-wrap">
            <div class="mix-bar">${segs}</div>
            <div class="mix-chips${onDark ? ' on-dark' : ''}">${chips}</div>
          </div>`;
    }

    // ---- One terminal row ----------------------------------------------------
    function buildRowHtml(r, index, isGt) {
        const rate   = isGt ? rateColorOnDark(r.successPercent) : rateColor(r.successPercent);
        const amount = 'AED ' + esc(fmt(r.capturedAmount));

        const rateCell = `<span class="rate-mini">
                 <span class="rate-track${isGt ? ' on-dark' : ''}"><span class="rate-fill" style="width:${r.successPercent}%;background:${rate}"></span></span>
                 <span class="rate-val" style="color:${rate}">${r.successPercent}%</span>
               </span>`;

        return `
      <div class="trow${isGt ? ' gt' : ''}">
        <div class="t-idx">${isGt ? '' : index + 1}</div>
        <div class="t-name">${isGt ? 'Grand Total' : esc(r.terminal_name)}${
            isGt ? `<span class="t-sub">${rows.length} terminals &middot; ${activeCount} active</span>` : ''}</div>
        <div class="t-val">${int(r.totalTxn)}</div>
        <div class="t-val t-cap">${int(r.capturedTxn)}</div>
        <div class="t-val t-amt">${amount}</div>
        <div class="t-rate">${rateCell}</div>
        ${buildMixHtml(r, isGt)}
      </div>`;
    }

    const terminalRows = rows.length
        ? rows.map((r, i) => buildRowHtml(r, i, false)).join('')
        : '<div class="t-empty">No terminal activity recorded for this period.</div>';
    const gtRowHtml = grandTotal ? buildRowHtml(grandTotal, -1, true) : '';

    // ---- Shared payment-method legend (decodes every stacked bar) -------------
    const mixLegend = MIX_METHODS.map(m =>
        `<span class="lg-item"><i style="background:${pmColor(m.key)}"></i>${esc(pmLabel(m.key))}</span>`).join('');

    // ---- Payment method capture rates ----------------------------------------
    const pmItems = paymentMethods.map(pm => {
        const color  = pmColor(pm.payment_type);
        const rColor = rateColor(pm.captureRate);
        const idle   = pm.totalTxn === 0;
        return `
      <div class="pm-item">
        <div class="pm-top">
          <span class="pm-dot" style="background:${esc(color)}"></span>
          <span class="pm-label">${esc(pmLabel(pm.payment_type))}</span>
          <span class="pm-frac">${int(pm.capturedTxn)}/${int(pm.totalTxn)}</span>
          <span class="pm-rate" style="color:${idle ? PALETTE.faint : rColor}">${pm.captureRate}%</span>
        </div>
        <div class="pm-track"><div class="pm-fill" style="width:${pm.captureRate}%;background:${idle ? PALETTE.line : color}"></div></div>
        <div class="pm-sub">AED ${esc(fmt(pm.capturedAmount))} captured of AED ${esc(fmt(pm.totalAmount))}</div>
      </div>`;
    }).join('');

    // ---- EMI exception notice ------------------------------------------------
    const emi = paymentMethods.find(p => p.payment_type === 'EMI');
    const noticeHtml = (emi && emi.totalTxn > 0 && emi.captureRate === 0) ? `
      <div class="notice">
        <span class="notice-icon">!</span>
        <span class="notice-text"><b>EMI capture failure.</b> ${int(emi.totalTxn)} transaction${emi.totalTxn === 1 ? '' : 's'}
          worth AED ${esc(fmt(emi.totalAmount))} attempted at 0% capture. Acquirer routing requires review.</span>
      </div>` : '';

    // ---- Captured-mix donut --------------------------------------------------
    const donutMethods     = paymentMethods.filter(pm => !DONUT_EXCLUDED_TYPES.has(pm.payment_type));
    const totalCapturedTxn = donutMethods.reduce((sum, p) => sum + (p.capturedTxn || 0), 0);
    const DONUT_CIRC       = 2 * Math.PI * 42;
    let cumulative = 0;
    const donutSegments = donutMethods.map(pm => {
        const txn     = pm.capturedTxn || 0;
        const percent = totalCapturedTxn > 0 ? +((txn / totalCapturedTxn) * 100).toFixed(1) : 0;
        const dash    = totalCapturedTxn > 0 ? (txn / totalCapturedTxn) * DONUT_CIRC : 0;
        const offset  = cumulative;
        cumulative += dash;
        return { label: pmLabel(pm.payment_type), color: pmColor(pm.payment_type), txn, percent, dash, offset };
    });

    const donutHtml = totalCapturedTxn > 0 ? `
      <div class="panel side-panel">
        <div class="panel-hdr">Captured Mix</div>
        <div class="donut-wrap">
          <svg class="donut-svg" viewBox="0 0 100 100">
            <circle cx="50" cy="50" r="42" fill="none" stroke="#EEF2F7" stroke-width="13"></circle>
            ${donutSegments.filter(s => s.txn > 0).map(s =>
              `<circle cx="50" cy="50" r="42" fill="none" stroke="${s.color}" stroke-width="13"
                 stroke-dasharray="${s.dash} ${DONUT_CIRC - s.dash}" stroke-dashoffset="${-s.offset}"
                 transform="rotate(-90 50 50)"></circle>`).join('')}
            <text x="50" y="48" text-anchor="middle" class="donut-num">${int(totalCapturedTxn)}</text>
            <text x="50" y="59" text-anchor="middle" class="donut-cap">CAPTURED TXNS</text>
          </svg>
          <div class="donut-legend">
            ${donutSegments.map(s => `
              <div class="dl-row">
                <span class="dl-dot" style="background:${s.color}"></span>
                <span class="dl-lbl">${esc(s.label)}</span>
                <span class="dl-txn">${int(s.txn)}</span>
                <span class="dl-pct">${s.percent}%</span>
              </div>`).join('')}
          </div>
        </div>
      </div>` : '';

    const volByValue = cards.totalAmount > 0
        ? ((cards.capturedAmount / cards.totalAmount) * 100).toFixed(1)
        : '0.0';

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8"/>
  <title>${esc(title)} – ${esc(dateRange)}</title>
  <style>
    @page { size: 1400px 900px; margin: 8mm 10mm; }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body { overflow: hidden; }

    /* Arial is absent from most Linux server images and the fit loop MEASURES
       text, so a silent family fallback would change the chosen scale and shift
       the whole layout. 'Liberation Sans' is metric-compatible with Arial and
       ships on virtually every distro, so UAT and Production render identically. */
    body {
      font-family: 'Liberation Sans', Arial, 'DejaVu Sans', Helvetica, sans-serif;
      font-size: 18px; line-height: 1.3; color: ${PALETTE.ink}; background: #FFFFFF;
      width: 1324px; height: 836px; overflow: hidden;
      text-rendering: geometricPrecision; -webkit-font-smoothing: antialiased;
    }
    /* Narrower than the page so the fit loop can scale the report UP to fill it. */
    #report-root { transform-origin: top left; width: 1000px; display: flex; flex-direction: column; }

    /* ================= Masthead ================= */
    .masthead {
      display: flex; justify-content: space-between; align-items: center;
      background: ${PALETTE.navy}; border-radius: 8px 8px 0 0; padding: 14px 20px;
    }
    .mh-plate { background: #FFFFFF; border-radius: 7px; padding: 10px 20px; display: flex; align-items: center; }
    .brand-logo { height: 54px; width: auto; display: block; }
    .mh-right { text-align: right; }
    .mh-title { font-size: 27px; font-weight: 800; color: #FFFFFF; letter-spacing: -0.3px; }
    .mh-period { font-size: 17px; font-weight: 700; color: ${PALETTE.onNavy}; margin-top: 4px; }
    .mh-meta { font-size: 15px; font-weight: 700; color: #7E96B4; margin-top: 6px; letter-spacing: 0.2px; }
    .mh-meta i { display: inline-block; width: 1px; height: 11px; background: #3A4E67;
      margin: 0 9px; vertical-align: -1px; font-style: normal; }
    .mh-accent { height: 4px; background: linear-gradient(90deg, ${PALETTE.brand} 0%, #2E86D8 55%, ${PALETTE.green} 100%);
      margin-bottom: 9px; }

    /* ================= KPI cards ================= */
    .kpi-row { display: flex; gap: 8px; margin-bottom: 9px; }
    .kpi {
      flex: 1; min-width: 0; background: ${PALETTE.wash};
      border: 1px solid ${PALETTE.line}; border-left: 4px solid ${PALETTE.brand};
      border-radius: 5px; padding: 9px 13px 10px;
    }
    .kpi.k-ok   { border-left-color: ${PALETTE.green}; }
    .kpi.k-warn { border-left-color: ${PALETTE.amber}; }
    .kpi.k-info { border-left-color: ${PALETTE.steel}; }
    .kpi-label { font-size: 15px; font-weight: 800; letter-spacing: 1px; text-transform: uppercase;
      color: ${PALETTE.muted}; margin-bottom: 5px; }
    .kpi-value { font-size: 34px; font-weight: 800; line-height: 1.05; letter-spacing: -0.8px; color: ${PALETTE.navy}; }
    .kpi-value .cur { font-size: 17px; font-weight: 800; color: ${PALETTE.muted}; margin-right: 4px; letter-spacing: 0; }
    .kpi-value.v-ok   { color: ${PALETTE.green}; }
    .kpi-value.v-warn { color: ${PALETTE.amber}; }
    .kpi-value.v-info { color: ${PALETTE.steel}; }
    .kpi-sub { font-size: 16px; font-weight: 700; color: ${PALETTE.muted}; margin-top: 5px; }
    .kpi-sub b { color: ${PALETTE.ink}; }
    .kpi-meter { height: 4px; background: #DCE3ED; border-radius: 2px; overflow: hidden; margin-top: 7px; }
    .kpi-meter span { display: block; height: 100%; border-radius: 2px; background: ${PALETTE.brand}; }

    /* ================= Main split ================= */
    .main { display: flex; gap: 9px; align-items: stretch; flex: 1 1 auto; min-height: 0; }
    .col-main { flex: 1; min-width: 0; display: flex; }
    .table-panel { display: flex; flex-direction: column; width: 100%; }
    .trows { flex: 1 1 auto; }
    .col-side { width: 25%; flex-shrink: 0; display: flex; flex-direction: column; gap: 9px; }
    .col-side .side-panel:last-child { flex: 1 1 auto; }

    .panel { border: 1px solid ${PALETTE.line}; border-radius: 6px; overflow: hidden; background: #FFFFFF; }
    .panel-hdr {
      background: ${PALETTE.navy}; color: #FFFFFF; padding: 8px 14px;
      font-size: 19px; font-weight: 800; letter-spacing: 0.8px; text-transform: uppercase;
      display: flex; align-items: center; gap: 12px;
    }
    .panel-hdr .hdr-note { font-size: 15px; font-weight: 700; letter-spacing: 0.3px;
      text-transform: none; color: ${PALETTE.onNavy}; }
    .panel-legend { margin-left: auto; display: flex; gap: 13px; }
    .lg-item { display: flex; align-items: center; gap: 5px; font-size: 14px; font-weight: 700;
      letter-spacing: 0.2px; text-transform: none; color: ${PALETTE.onNavy}; white-space: nowrap; }
    .lg-item i { width: 9px; height: 9px; border-radius: 50%; display: inline-block; }

    /* ================= Terminal rows ================= */
    /* One grid shared by the header strip and every row, so columns stay locked. */
    .thead, .trow {
      display: grid;
      grid-template-columns: 34px minmax(0, 1fr) 104px 104px 172px 190px;
      align-items: center; column-gap: 12px;
    }
    .thead {
      background: ${PALETTE.wash}; border-bottom: 1px solid ${PALETTE.line};
      padding: 6px 14px; font-size: 14px; font-weight: 800;
      letter-spacing: 0.7px; text-transform: uppercase; color: ${PALETTE.muted};
    }
    .thead span:nth-child(n+3) { text-align: right; }
    .trow { padding: 8px 14px; border-bottom: 1px solid #EEF2F7; row-gap: 5px; page-break-inside: avoid; }
    .trows .trow:nth-child(even) { background: #FBFCFE; }
    .t-idx  { font-size: 15px; font-weight: 700; color: ${PALETTE.faint}; text-align: right; }
    .t-name { font-size: 23px; font-weight: 800; color: ${PALETTE.navy}; min-width: 0;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .t-sub  { display: block; font-size: 14px; font-weight: 700; letter-spacing: 0.4px;
      color: ${PALETTE.onNavy}; text-transform: uppercase; margin-top: 2px; }
    .t-val  { font-size: 25px; font-weight: 800; color: ${PALETTE.ink}; text-align: right; white-space: nowrap; }
    .t-cap  { color: ${PALETTE.green}; }
    .t-amt  { color: ${PALETTE.navy}; }
    .t-rate { text-align: right; }
    .t-empty { padding: 40px 0; text-align: center; font-size: 20px; color: ${PALETTE.faint}; }

    .rate-mini  { display: inline-flex; align-items: center; gap: 9px; justify-content: flex-end; width: 100%; }
    .rate-track { flex: 1; min-width: 0; max-width: 104px; height: 9px; background: #DDE4EE;
      border-radius: 5px; overflow: hidden; }
    .rate-track.on-dark { background: rgba(255,255,255,0.22); }
    .rate-fill  { display: block; height: 100%; border-radius: 5px; }
    .rate-val   { font-size: 23px; font-weight: 800; min-width: 66px; text-align: right; white-space: nowrap; }

    /* Stacked captured-mix bar, spanning the full row width under the metrics. */
    .mix-wrap { grid-column: 1 / -1; margin-top: 3px; }
    .mix-bar  { display: flex; height: 13px; border-radius: 3px; overflow: hidden; background: #EEF2F7; }
    .mix-seg  { display: flex; align-items: center; justify-content: center; height: 100%; min-width: 0; }
    .mix-seg-pct { font-size: 11px; font-weight: 800; color: #FFFFFF; letter-spacing: 0.2px; }
    .mix-chips { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr));
      gap: 4px 6px; margin-top: 5px; }
    .mix-chip  { display: flex; align-items: baseline; gap: 4px; font-size: 13px;
      white-space: nowrap; min-width: 0; }
    .mix-chip i { width: 9px; height: 9px; border-radius: 50%; display: inline-block; align-self: center; }
    .mix-chip b { font-weight: 800; color: ${PALETTE.ink}; }
    .mix-chip-pct { font-weight: 800; color: ${PALETTE.brand}; }
    .mix-chip small { font-size: 12px; font-weight: 700; color: ${PALETTE.muted}; }
    .trow.gt .mix-chips { grid-template-columns: repeat(5, auto); justify-content: space-between; }
    .mix-chips.on-dark .mix-chip b { color: #FFFFFF; }
    .mix-chips.on-dark .mix-chip-pct { color: #7FB4F0; }
    .mix-chips.on-dark .mix-chip small { color: ${PALETTE.onNavy}; }

    /* Grand total */
    .trow.gt { background: ${PALETTE.navy}; border-bottom: none; border-radius: 0 0 5px 5px;
      padding-top: 11px; padding-bottom: 11px; }
    .trow.gt .t-name { color: #FFFFFF; letter-spacing: 0.3px; }
    .trow.gt .t-val  { color: ${PALETTE.onNavy}; }
    .trow.gt .t-cap, .trow.gt .t-amt { color: #4ECB8B; }
    .trow.gt .mix-bar { background: rgba(255,255,255,0.14); }

    /* ================= Side panels ================= */
    .side-panel { display: flex; flex-direction: column; }
    .donut-wrap { padding: 13px 12px 15px; display: flex; flex-direction: column; align-items: center;
      justify-content: space-around; gap: 12px; flex: 1; }
    .donut-svg  { width: 150px; height: 150px; flex-shrink: 0; }
    .donut-num  { font-size: 12px; font-weight: 800; fill: ${PALETTE.navy}; }
    .donut-cap  { font-size: 4.6px; font-weight: 800; fill: ${PALETTE.muted}; letter-spacing: 0.4px; }
    .donut-legend { width: 100%; display: flex; flex-direction: column; gap: 7px; }
    .dl-row { display: flex; align-items: center; gap: 8px; font-size: 16px; }
    .dl-dot { width: 11px; height: 11px; border-radius: 50%; flex-shrink: 0; }
    .dl-lbl { flex: 1; font-weight: 700; color: ${PALETTE.ink}; overflow: hidden;
      text-overflow: ellipsis; white-space: nowrap; }
    .dl-txn { font-weight: 700; color: ${PALETTE.faint}; }
    .dl-pct { font-weight: 800; color: ${PALETTE.navy}; min-width: 46px; text-align: right; }

    .pm-list { padding: 12px 13px 14px; display: flex; flex-direction: column;
      justify-content: space-around; gap: 12px; flex: 1; }
    .pm-top  { display: flex; align-items: center; gap: 8px; margin-bottom: 5px; }
    .pm-dot  { width: 11px; height: 11px; border-radius: 50%; flex-shrink: 0; }
    .pm-label { flex: 1; font-size: 17px; font-weight: 800; color: ${PALETTE.navy}; }
    .pm-frac  { font-size: 15px; font-weight: 700; color: ${PALETTE.muted}; }
    .pm-rate  { font-size: 18px; font-weight: 800; min-width: 52px; text-align: right; }
    .pm-track { height: 7px; background: #EEF2F7; border-radius: 4px; overflow: hidden; margin-bottom: 4px; }
    .pm-fill  { height: 100%; border-radius: 4px; }
    .pm-sub   { font-size: 14px; font-weight: 700; color: ${PALETTE.faint}; }

    .notice { display: flex; gap: 9px; align-items: flex-start; background: #FDF6EC;
      border: 1px solid #F0DCC0; border-left: 4px solid ${PALETTE.amber};
      border-radius: 5px; padding: 9px 11px; }
    .notice-icon { width: 17px; height: 17px; border-radius: 50%; background: ${PALETTE.amber};
      color: #FFFFFF; font-size: 12px; font-weight: 800; text-align: center; line-height: 17px; flex-shrink: 0; }
    .notice-text { font-size: 14px; font-weight: 700; color: #7A5A2E; line-height: 1.45; }
    .notice-text b { color: ${PALETTE.alert}; }

    /* ================= Footer ================= */
    .foot { display: flex; justify-content: space-between; align-items: center;
      margin-top: 9px; padding-top: 7px; border-top: 1px solid ${PALETTE.line};
      font-size: 14px; font-weight: 700; color: ${PALETTE.faint}; letter-spacing: 0.3px; }
    .foot b { color: ${PALETTE.muted}; font-weight: 800; }

    @media print {
      * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
      html, body { width: 1324px; height: 836px; overflow: hidden; }
      #report-root { page-break-inside: avoid; break-inside: avoid; }
    }
${dense ? DENSE_MODE_CSS : ROOMY_MODE_CSS}
  </style>
</head>
<body>
<div id="report-root">

  <div class="masthead">
    <div class="mh-plate"><img class="brand-logo" src="${VEPAY_LOGO_DATA_URI}" alt="VePay" /></div>
    <div class="mh-right">
      <div class="mh-title">${esc(title)}</div>
      <div class="mh-period">${esc(periodLabel)} &middot; ${esc(dateRange)}</div>
      <div class="mh-meta">
        <span>Currency AED</span><i></i>
        <span>${esc(int(cards.totalTxn))} total requests</span><i></i>
        <span>Generated ${esc(generatedStamp())}</span>
      </div>
    </div>
  </div>
  <div class="mh-accent"></div>

  <div class="kpi-row">
    <div class="kpi">
      <div class="kpi-label">Captured Volume</div>
      <div class="kpi-value"><span class="cur">AED</span>${esc(fmt(cards.capturedAmount))}</div>
      <div class="kpi-sub">of AED ${esc(fmt(cards.totalAmount))} attempted &middot; <b>${volByValue}%</b> by value</div>
      <div class="kpi-meter"><span style="width:${volByValue}%"></span></div>
    </div>
    <div class="kpi k-ok">
      <div class="kpi-label">Capture Success Rate</div>
      <div class="kpi-value v-ok">${esc(String(cards.successPercent))}%</div>
      <div class="kpi-sub"><b>${esc(int(cards.capturedTxn))}</b> captured of ${esc(int(cards.totalTxn))} requests</div>
      <div class="kpi-meter"><span style="width:${cards.successPercent}%;background:${PALETTE.green}"></span></div>
    </div>
    <div class="kpi k-warn">
      <div class="kpi-label">Cancellations</div>
      <div class="kpi-value v-warn">${esc(int(cards.droppedTxn))}</div>
      <div class="kpi-sub"><b>${esc(String(cards.droppedPercent))}%</b> of requests dropped before capture</div>
      <div class="kpi-meter"><span style="width:${cards.droppedPercent}%;background:${PALETTE.amber}"></span></div>
    </div>
    <div class="kpi k-info">
      <div class="kpi-label">Refunds</div>
      <div class="kpi-value v-info">${esc(int(cards.refundedTxn))}</div>
      <div class="kpi-sub">AED ${esc(fmt(cards.refundedAmount || 0))} refunded &middot; <b>${esc(String(cards.refundedPercent))}%</b> of requests</div>
      <div class="kpi-meter"><span style="width:${cards.refundedPercent}%;background:${PALETTE.steel}"></span></div>
    </div>
  </div>

  <div class="main">
    <div class="col-main">
      <div class="panel table-panel">
        <div class="panel-hdr">
          <span>Terminal Settlement Breakdown</span>
          <span class="hdr-note">attempted vs captured</span>
          <span class="panel-legend">${mixLegend}</span>
        </div>
        <div class="thead">
          <span></span><span>Terminal</span><span>Attempted</span><span>Captured</span>
          <span>AED Captured</span><span>Capture Rate</span>
        </div>
        <div class="trows">${terminalRows}</div>
        ${gtRowHtml}
      </div>
    </div>

    <div class="col-side">
      ${donutHtml}
      ${noticeHtml}
      <div class="panel side-panel">
        <div class="panel-hdr"><span>Capture Rate by Method</span></div>
        <div class="pm-list">${pmItems}</div>
      </div>
    </div>
  </div>

  <div class="foot">
    <span>Strictly Confidential &mdash; Vernost Tech Ventures Pvt. Ltd.</span>
    <span>Generated ${esc(generatedStamp())} &middot; Amounts in AED</span>
  </div>

</div>
</body>
</html>`;
}

// ---------------------------------------------------------------------------
// PDF generation via puppeteer
// ---------------------------------------------------------------------------

// Common Chromium/Chrome locations on Linux/macOS/Windows
const CHROMIUM_CANDIDATES = [
    config.chromium_path,           // override via env var
    '/usr/bin/chromium-browser',
    '/usr/bin/chromium',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/google-chrome',
    '/snap/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
];

function findChromiumExecutable() {
    const fs = require('fs');
    for (const p of CHROMIUM_CANDIDATES) {
        if (p && fs.existsSync(p)) return p;
    }
    // Try to use puppeteer's bundled chromium if available
    try {
        const puppeteerFull = require('puppeteer');
        if (puppeteerFull.executablePath && puppeteerFull.executablePath()) {
            return puppeteerFull.executablePath();
        }
    } catch (_) { /* puppeteer (full) not installed, ignore */ }
    throw new Error(
        'No Chromium/Chrome executable found. Install chromium-browser on the server ' +
        '(apt-get install chromium-browser) or set CHROMIUM_PATH in your .env to the ' +
        'full path of your Chrome/Chromium binary (e.g. /usr/bin/chromium-browser).'
    );
}

async function generatePdf(html) {
    const executablePath = findChromiumExecutable();
    const browser = await puppeteer.launch({
        executablePath,
        headless: 'new',
        // The font-rendering flags below are what make Production match UAT. Chromium
        // applies host-specific hinting/subpixel positioning by default, which changes
        // glyph advance widths; since the fit loop measures text, that difference
        // propagates into the chosen scale and therefore the whole layout. Disabling
        // hinting and forcing a 1x device scale makes text metrics identical on every
        // host regardless of the local fontconfig setup or Chromium build.
        args: [
            '--no-sandbox',
            '--disable-setuid-sandbox',
            '--disable-gpu',
            '--disable-dev-shm-usage',
            '--font-render-hinting=none',
            '--disable-font-subpixel-positioning',
            '--disable-lcd-text',
            '--force-device-scale-factor=1',
        ],
    });
    try {
        const page = await browser.newPage();
        // Fixed viewport at 1x so layout measurements never depend on a host default.
        await page.setViewport({ width: 1400, height: 900, deviceScaleFactor: 1 });
        await page.setContent(html, { waitUntil: 'networkidle0' });
        // Wait for font loading to settle BEFORE measuring, otherwise the fit loop can
        // measure fallback metrics and lock in a scale that is wrong once the real
        // font arrives.
        await page.evaluate(() => (document.fonts && document.fonts.ready ? document.fonts.ready : null));

        // Scale #report-root down so the whole report fits on a single page,
        // mirroring the download report's fitAndPrint() behaviour. The body is
        // locked to one page (1324x836 usable) with overflow:hidden so the PDF
        // engine only ever emits one page regardless of terminal count.
        await page.evaluate(() => {
            const root = document.getElementById('report-root');
            if (!root) return;
            const pageW = 1324; // usable width  (1400 - ~10mm L/R margins)
            const pageH = 836;  // usable height (900  - ~8mm  T/B margins)
            root.style.transformOrigin = 'top left';
            root.style.transform = 'none';
            root.style.minHeight = '0px';

            // WIDTH-DRIVEN FIT — the report ALWAYS spans the full page width.
            //
            // The scale is always pageW / designW, so after scaling the rendered
            // width is exactly pageW: there is never a blank strip on the right.
            // Height is fitted by WIDENING the design width (which reflows the
            // content shorter and lowers the scale) instead of by shrinking the
            // scale — shrinking the scale would also shrink the width and leave
            // the right side of the page empty.
            //
            // Starting narrow gives the largest possible text; the loop only
            // widens if the scaled height would overflow the page.
            const fits = w => {
                root.style.width = w + 'px';
                return root.scrollHeight * (pageW / w) <= pageH;
            };

            let designW = 820;
            for (let i = 0; i < 120; i++) {
                if (fits(designW)) break;
                designW += 30;
                if (designW >= 4200) break;
            }

            // Coarse steps overshoot whenever a reflow (a wrapping chip row, a
            // column collapsing) drops the height sharply between two probes.
            // Walk back in 5px steps to recover the largest scale that still
            // fits, which is worth several points of type size on a dense report.
            for (let i = 0; i < 24 && designW > 820; i++) {
                if (!fits(designW - 5)) break;
                designW -= 5;
            }

            const scale = pageW / designW;
            root.style.width = designW + 'px';

            // Fill the page. Without this the report stops wherever its natural
            // height lands and leaves a dead band at the foot of the sheet; the
            // flex chain inside .main absorbs the slack instead.
            root.style.minHeight = (pageH / scale) + 'px';
            root.style.transform = 'scale(' + scale + ')';
            root.style.height = (root.scrollHeight * scale) + 'px';
        });

        const pdfBuffer = await page.pdf({
            width:           '1400px',
            height:          '900px',
            printBackground: true,
            pageRanges:      '1',
            margin:          { top: '8mm', right: '10mm', bottom: '8mm', left: '10mm' },
        });
        return pdfBuffer;
    } finally {
        await browser.close();
    }
}

// ---------------------------------------------------------------------------
// Email sending
// ---------------------------------------------------------------------------

async function sendReportEmail(pdfBuffer, filename, subject, recipients, summary) {
    const smtp = await SmtpConfig.findOne().lean();
    if (!smtp) throw new Error('SMTP configuration not found');

    const cleanedRecipients = recipients
        .map(e => e.trim().replace(/['"`[\]]/g, ''))
        .filter(e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e));

    if (cleanedRecipients.length === 0) throw new Error('No valid recipient email addresses');

    const transporter = nodemailer.createTransport({
        host:   smtp.Server,
        port:   Number(smtp.PORT || smtp.Port || 587),
        secure: Number(smtp.PORT || smtp.Port) === 465,
        auth:   { user: smtp.User, pass: smtp.Password },
    });

    const fmtM = formatMoney;
    const escE = escapeHtml;

    const kpis = summary ? [
        ['Captured Volume', 'AED ' + fmtM(summary.capturedAmount), 'of AED ' + fmtM(summary.totalAmount) + ' attempted'],
        ['Capture Success', summary.successPercent + '%', Number(summary.capturedTxn).toLocaleString('en-AE') + ' of ' + Number(summary.totalTxn).toLocaleString('en-AE') + ' requests'],
        ['Cancellations',   Number(summary.droppedTxn).toLocaleString('en-AE'),  summary.droppedPercent + '% of requests'],
        ['Refunds',         Number(summary.refundedTxn).toLocaleString('en-AE'), summary.refundedPercent + '% of requests'],
    ] : [];

    const kpiRowsHtml = kpis.map(([label, value, sub]) => `
        <tr>
          <td style="padding:11px 14px;border-bottom:1px solid #EDF1F6;">
            <div style="font-family:Arial,Helvetica,sans-serif;font-size:10px;font-weight:bold;letter-spacing:1px;text-transform:uppercase;color:#6B7280;">${escE(label)}</div>
            <div style="font-family:Arial,Helvetica,sans-serif;font-size:18px;font-weight:bold;color:#0D1B2A;padding-top:3px;">${escE(value)}</div>
            <div style="font-family:Arial,Helvetica,sans-serif;font-size:11px;color:#9CA3AF;padding-top:2px;">${escE(sub)}</div>
          </td>
        </tr>`).join('');

    const kpiBlockHtml = kpiRowsHtml ? `
        <tr><td style="padding:14px 24px 0;">
          <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="border:1px solid #E4E8EE;border-radius:4px;">
            ${kpiRowsHtml}
          </table>
        </td></tr>` : '';

    const htmlBody = `
<!DOCTYPE html>
<html>
<body style="margin:0;padding:24px 0;background:#F6F8FB;">
  <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="background:#F6F8FB;">
    <tr><td align="center">
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="620" style="width:620px;max-width:620px;background:#FFFFFF;border:1px solid #E4E8EE;border-radius:6px;overflow:hidden;">

        <tr>
          <td style="background:#0D1B2A;padding:20px 24px;">
            <div style="font-family:Arial,Helvetica,sans-serif;font-size:22px;font-weight:bold;color:#FFFFFF;letter-spacing:-0.5px;">Ve<span style="color:#3CB371;">Pay</span></div>
            <div style="font-family:Arial,Helvetica,sans-serif;font-size:10px;font-weight:bold;letter-spacing:1.4px;text-transform:uppercase;color:#8FA6C4;padding-top:5px;">Settlement Reporting</div>
          </td>
        </tr>
        <tr><td style="height:3px;background:#1A5FBE;line-height:3px;font-size:0;">&nbsp;</td></tr>

        <tr>
          <td style="padding:22px 24px 4px;">
            <div style="font-family:Arial,Helvetica,sans-serif;font-size:16px;font-weight:bold;color:#0D1B2A;line-height:1.35;">${escE(subject)}</div>
            <div style="font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#6B7280;padding-top:8px;line-height:1.6;">
              The settlement report for this period is attached as a PDF. Headline totals are summarised below.
            </div>
          </td>
        </tr>

        ${kpiBlockHtml}

        <tr>
          <td style="padding:18px 24px 4px;">
            <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="font-family:Arial,Helvetica,sans-serif;font-size:12px;">
              <tr>
                <td style="padding:5px 0;color:#6B7280;width:110px;">Attachment</td>
                <td style="padding:5px 0;color:#0D1B2A;font-weight:bold;">${escE(filename)}</td>
              </tr>
              <tr>
                <td style="padding:5px 0;color:#6B7280;">Generated</td>
                <td style="padding:5px 0;color:#0D1B2A;">${escE(generatedStamp())}</td>
              </tr>
              <tr>
                <td style="padding:5px 0;color:#6B7280;">Currency</td>
                <td style="padding:5px 0;color:#0D1B2A;">AED</td>
              </tr>
            </table>
          </td>
        </tr>

        <tr>
          <td style="padding:16px 24px 22px;">
            <div style="font-family:Arial,Helvetica,sans-serif;font-size:11px;color:#9CA3AF;line-height:1.6;border-top:1px solid #EDF1F6;padding-top:12px;">
              Automated notification from the VePay settlement scheduler. Please do not reply to this message.
            </div>
          </td>
        </tr>

        <tr>
          <td style="background:#F6F8FB;padding:12px 24px;border-top:1px solid #E4E8EE;">
            <div style="font-family:Arial,Helvetica,sans-serif;font-size:10px;color:#9CA3AF;letter-spacing:0.3px;">
              Strictly Confidential &mdash; VePay Settlement Report &nbsp;&middot;&nbsp; &copy; ${new Date().getFullYear()} VePay
            </div>
          </td>
        </tr>

      </table>
    </td></tr>
  </table>
</body>
</html>`;

    const emailPromises = cleanedRecipients.map(recipient => {
        const message = {
            from:        smtp.from_email,
            to:          recipient,
            subject,
            html:        htmlBody,
            attachments: [{ filename, content: pdfBuffer, contentType: 'application/pdf' }],
        };
        if (smtp.Bcc && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(smtp.Bcc.trim())) {
            message.bcc = smtp.Bcc.trim();
        }
        return transporter.sendMail(message);
    });

    await Promise.all(emailPromises);
}

// ---------------------------------------------------------------------------
// Public: generate data → PDF → email
// ---------------------------------------------------------------------------

/**
 * @param {'daily'|'weekly'|'monthly'} reportType
 * @param {Date} startDate
 * @param {Date} endDate
 * @param {string} mid
 * @param {string[]} recipients
 */
async function generateAndSendReport(reportType, startDate, endDate, mid, recipients) {
    const title    = REPORT_TITLES[reportType] || 'Settlement Report';

    // Format dates as IST (Asia/Kolkata, UTC+5:30) for display in the report/email.
    // The startDate/endDate are UTC representations of IST boundaries,
    // so we add IST offset before extracting year/month/day.
    const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
    const istDateStr = d => {
        const ist = new Date(d.getTime() + IST_OFFSET_MS);
        const y   = ist.getUTCFullYear();
        const m   = String(ist.getUTCMonth() + 1).padStart(2, '0');
        const day = String(ist.getUTCDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
    };
    const fromStr   = istDateStr(startDate);
    const toStr     = istDateStr(endDate);
    const dateRange = fromStr === toStr ? fromStr : `${fromStr} to ${toStr}`;

    const data = await getEodData(startDate, endDate, mid);

    const html      = generateHtml(data, reportType, dateRange);
    const pdfBuffer = await generatePdf(html);

    const filename = `vepay_${reportType}_report_${fromStr}${fromStr !== toStr ? `_to_${toStr}` : ''}.pdf`;
    const subject  = `VePay ${title} – ${dateRange}`;

    await sendReportEmail(pdfBuffer, filename, subject, recipients, data.cards);

    return { success: true, filename, dateRange };
}

module.exports = { generateAndSendReport, generateHtml, generatePdf };
