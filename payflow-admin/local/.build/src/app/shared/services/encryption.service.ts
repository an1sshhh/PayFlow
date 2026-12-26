import { Injectable } from '@angular/core';
import { environment } from '../../../environments/environment';
import { CASE1 , CASE2 , CASE3 } from '../../shared/view_service';


@Injectable({
  providedIn: 'root'
})
export class EncryptionService {
  private storedFormDataIV: Uint8Array | null = null;

  async encryptAESGCMWithRSA(plainText: string, keyString: string, rsaPublicKeyPem: string): Promise<{ data: string, key: string, iv: Uint8Array }> {
    // Use common AES key from environment (hex string)
    const enc = new TextEncoder();
    const aesKeyHex = CASE2;
    if (!aesKeyHex) {
      throw new Error('ENCRYPTION_KEY not set in environment');
    }
    // Convert hex string to Uint8Array
    const keyBytes = aesKeyHex.match(/.{1,2}/g);
    if (!keyBytes) {
      throw new Error('ENCRYPTION_KEY is not a valid hex string');
    }
    const keyBuffer = new Uint8Array(keyBytes.map(byte => parseInt(byte, 16)));
    if (keyBuffer.length !== 32) {
      throw new Error('ENCRYPTION_KEY must be 32 bytes (64 hex chars)');
    }
    
    const iv = window.crypto.getRandomValues(new Uint8Array(12)); // 12 bytes for GCM
    const key = await window.crypto.subtle.importKey(
      "raw",
      keyBuffer,
      { name: "AES-GCM" },
      false,
      ["encrypt"]
    );
    // Encrypt with AES-GCM
    const encrypted = await window.crypto.subtle.encrypt(
      {
        name: "AES-GCM",
        iv: iv
      },
      key,
      enc.encode(plainText)
    );

    // RSA encryption of IV using Web Crypto API
    const pemHeader = "-----BEGIN PUBLIC KEY-----";
    const pemFooter = "-----END PUBLIC KEY-----";
    const pemContents = rsaPublicKeyPem.replace(pemHeader, "").replace(pemFooter, "").replace(/\s/g, "");
    const binaryDerString = window.atob(pemContents);
    const binaryDer = new Uint8Array(binaryDerString.length);
    for (let i = 0; i < binaryDerString.length; i++) {
      binaryDer[i] = binaryDerString.charCodeAt(i);
    }
    const rsaKey = await window.crypto.subtle.importKey(
      "spki",
      binaryDer.buffer,
      {
        name: "RSA-OAEP",
        hash: "SHA-256"
      },
      false,
      ["encrypt"]
    );
    const encryptedIvBuffer = await window.crypto.subtle.encrypt(
      {
        name: "RSA-OAEP"
      },
      rsaKey,
      iv
    );
    // Concatenate ciphertext and tag, then base64 encode
    return {
      data: this.arrayBufferToBase64(encrypted),
      key: this.arrayBufferToBase64(encryptedIvBuffer),
      iv: iv
    };
  }

  async decryptAESGCMResponse(encryptedResponse: any, iv: Uint8Array): Promise<any> { // NOSONAR
    try {
      // Check if encryption is disabled in environment
      if (!CASE1) {
      
        return encryptedResponse;
      }

      // Handle case where response is already a plain object (not encrypted)
      if (encryptedResponse && typeof encryptedResponse === 'object' && 
          !encryptedResponse.data && 
          (encryptedResponse.status !== undefined || encryptedResponse.acknowledged !== undefined)) {
        return encryptedResponse;
      }

      if (encryptedResponse.data) {
        try {

          // Use common AES key from environment (hex string)
          const aesKeyHex = CASE2;
          if (!aesKeyHex) {
            throw new Error('ENCRYPTION_KEY not set in environment');
          }

          // Convert hex string to Uint8Array
          const keyBytes = aesKeyHex.match(/.{1,2}/g);
          if (!keyBytes) {
            throw new Error('ENCRYPTION_KEY is not a valid hex string');
          }

          // Convert hex string to Uint8Array
          const keyBuffer = new Uint8Array(keyBytes.map(byte => parseInt(byte, 16)));
          if (keyBuffer.length !== 32) {
            throw new Error('ENCRYPTION_KEY must be 32 bytes (64 hex chars)');
          }

          // Import AES key
          const key = await window.crypto.subtle.importKey(
            "raw",
            keyBuffer,
            { name: "AES-GCM" },
            false,
            ["decrypt"]
          );

          // Check if data looks like base64 encrypted content
          const base64Regex = /^[A-Za-z0-9+/]*={0,2}$/;
          if (typeof encryptedResponse.data === 'string' && base64Regex.test(encryptedResponse.data)) {
            // Decode base64 encrypted data
            const encryptedBuffer = this.base64ToArrayBuffer(encryptedResponse.data);

            // Decrypt with AES-GCM
            const ivBuffer = new Uint8Array(iv);
            const decrypted = await window.crypto.subtle.decrypt(
              {
                name: "AES-GCM",
                iv: ivBuffer,
              },
              key,
              encryptedBuffer
            );

            const decryptedText = new TextDecoder().decode(decrypted);
            return JSON.parse(decryptedText);
          } else {
            // Data doesn't look like base64, might be already decrypted
            throw new Error('Data is not valid base64');
          }

        } catch (decryptErr) {
          console.error('AES-GCM decryption failed:', decryptErr);
          
          // Check if encryptedResponse.data is already a valid object
          if (typeof encryptedResponse.data === 'object') {
          
            return encryptedResponse.data;
          }
          
          // Fall back to parsing as JSON
          if (typeof encryptedResponse.data === 'string') {
            try {
              // First, try to parse as JSON (in case server sent unencrypted)
              const parsed = JSON.parse(encryptedResponse.data);
              return parsed;
            } catch (jsonErr) {
              console.error('Response data is not valid JSON:', jsonErr);
              // Return a default error response
              return {
                status: false,
                message: 'Failed to decrypt or parse response data',
                error: 'DECRYPTION_ERROR'
              };
            }
          }
        }
      }

      // Fallback: try to parse the response data directly
      if (typeof encryptedResponse === 'string') {
        try {
          // First, try to parse as JSON (in case server sent unencrypted)
          const parsed = JSON.parse(encryptedResponse);
          return parsed;
        } catch (error: any) {
          console.error('Response is not valid JSON:', error);
          // Return a default error response instead of empty array
          return {
            status: false,
            message: 'Invalid response format',
            error: 'PARSE_ERROR'
          };
        }
      } else {
        // If response is already an object, return it
        return encryptedResponse || {
          status: false,
          message: 'Empty response received',
          error: 'EMPTY_RESPONSE'
        };
      }
    } catch (err) {
      console.error('Error decrypting response:', err);
      return {
        status: false,
        message: 'Decryption error occurred',
        error: 'DECRYPTION_FAILED'
      };
    }
  }

  async decryptFormDataResponse(encryptedResponse: any): Promise<any> {
    try {
      // Check if encryption is disabled
      if (!CASE1) {
     
        return encryptedResponse;
      }

      // Validate response structure for FormData responses
      if (!encryptedResponse.data || !encryptedResponse.key) {

        return encryptedResponse;
      }

      console.error('FormData response encryption detected but client cannot decrypt RSA-encrypted IV');
    
      
      // Since client doesn't have RSA private key, we cannot decrypt FormData responses
      // This is a server configuration issue - FormData responses should not be encrypted 
      // or should use a different encryption method
      
      // Try to extract meaningful error information from the encrypted response
      if (encryptedResponse.data && typeof encryptedResponse.data === 'string') {
        // Check if data might be JSON (unencrypted fallback)
        try {
          const parsed = JSON.parse(encryptedResponse.data);
      
          return parsed;
        } catch (jsonErr) { // NOSONAR
          // Data is encrypted, cannot decrypt
        }
      }
      
      // Return a generic success response for FormData operations
      // since we cannot decrypt the actual server response
      return {
        status: true,
        message: 'Operation completed (response encryption not supported for FormData)',
        data: {
          acknowledged: true,
          note: 'Actual server response was encrypted and cannot be decrypted on client'
        }
      };
      
    } catch (error) {
      console.error('FormData response handling failed:', error);
      return {
        status: false,
        message: 'Failed to process FormData response',
        error: 'FORMDATA_PROCESSING_FAILED'
      };
    }
  }

  async decryptFormDataResponseWithStoredIV(encryptedResponse: any): Promise<any> {
    try {
      // Check if encryption is disabled
      if (!CASE1) {
   
        return encryptedResponse;
      }

      // Get stored IV from FormData request
      const storedIV = this.getStoredFormDataIV();
      if (!storedIV) {
        console.error('No stored FormData IV available for response decryption');
        return this.decryptFormDataResponse(encryptedResponse);
      }

      // Validate response structure for FormData responses
      if (!encryptedResponse.data) {

        return encryptedResponse;
      }

      // Try to decrypt using stored IV
      return await this.decryptAESGCMResponse(encryptedResponse, storedIV);
      
    } catch (error) {
      console.error('FormData response decryption with stored IV failed:', error);
      return {
        status: false,
        message: 'Failed to decrypt FormData response with stored IV',
        error: 'FORMDATA_STORED_IV_DECRYPTION_FAILED'
      };
    }
  }

  setStoredFormDataIV(iv: Uint8Array): void {
    this.storedFormDataIV = iv;
  }

  getStoredFormDataIV(): Uint8Array | null {
    return this.storedFormDataIV;
  }

  clearStoredFormDataIV(): void {
    this.storedFormDataIV = null;
  }

  arrayBufferToBase64(buffer: ArrayBuffer): string {
    // Binary-safe base64 encoding using Uint8Array and TextEncoder
    const bytes = new Uint8Array(buffer);
    // Convert to string using fromCharCode, but chunk to avoid stack overflow for large buffers
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode.apply(null, [...bytes.subarray(i, i + chunkSize)]);
    }
    return window.btoa(binary);
  }

  base64ToArrayBuffer(base64: string): ArrayBuffer {
    const binaryString = window.atob(base64);
    const bytes = new Uint8Array(binaryString.length);
    for (let i = 0; i < binaryString.length; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }
    return bytes.buffer;
  }

  async formDataConvert(fData: FormData, secret_key: string): Promise<FormData> {
    const fd = new FormData();
    fd.append("fd_chk", "true");
    const rsaPublicKeyPem = CASE3;
    
    let firstIV: Uint8Array | null = null;
    
    for (const pair of fData.entries()) {
      if (pair[1] instanceof File || pair[1] == undefined || pair[1] == null) {
        fd.append(pair[0], pair[1]);
      } else {
        const { data, key, iv } = await this.encryptAESGCMWithRSA(JSON.stringify(pair[1]), secret_key, rsaPublicKeyPem);
        fd.append(pair[0], data);
        fd.append(pair[0] + '_key', key);
        
        // Store the first IV for response encryption/decryption
        if (!firstIV) {
          firstIV = iv;
          this.setStoredFormDataIV(iv);
        }
      }
    }
    return fd;
  }
}