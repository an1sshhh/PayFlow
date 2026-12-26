// Export functions for external use if needed
window.processSecureCardTokenPayment = processSecureCardTokenPayment;

const getPaymentData = () => {
	try {
		const paymentDataElement = document.getElementById('payment-data');
		if (!paymentDataElement) {
			console.warn('Payment data element not found');
			return {
				acquirer: {},
				order: {},
				merchant: {},
			};
		}

		let jsonData = paymentDataElement.textContent || paymentDataElement.innerText;
		if (!jsonData.trim()) {
			console.warn('Payment data is empty');
			return {
				acquirer: {},
				order: {},
				merchant: {},
			};
		}

		// Clean up the JSON string - remove extra whitespace and newlines
		jsonData = jsonData.trim();
		
		// Try to parse the JSON string with multiple safe fallbacks
		let parsedData;
		try {
			// First attempt: Standard JSON.parse
			parsedData = JSON.parse(jsonData);
		} catch (parseError) {
			console.warn('JSON.parse failed, attempting to fix common issues:', parseError.message);
			
			try {
				// Second attempt: Fix common JSON issues
				// 1. Convert unquoted property names to quoted names
				// 2. Replace single quotes with double quotes
				// 3. Remove trailing commas
				let fixedJson = jsonData
					// Quote unquoted property names
					.replace(/([{,]\s*)(\w+)(\s*):/g, '$1"$2"$3:')
					// Replace single quotes with double quotes (but not within strings)
					.replace(/'/g, '"')
					// Remove trailing commas before closing braces/brackets
					.replace(/,(\s*[}\]])/g, '$1');
				
				parsedData = JSON.parse(fixedJson);
			} catch (fixError) {
				console.error('Failed to parse even after fixing. Data might be corrupted:', fixError.message);				
				// Return empty objects instead of using eval
				return {
					acquirer: {},
					order: {},
					merchant: {},
				};
			}
		}
		
		// Validate that parsedData is an object
		if (!parsedData || typeof parsedData !== 'object') {
			console.error('Parsed data is not a valid object:', parsedData);
			return {
				acquirer: {},
				order: {},
				merchant: {},
			};
		}
		
		return {
			acquirer: parsedData.acquirer || {},
			order: parsedData.order || {},
			merchant: parsedData.merchant || {},
		};
	} catch (error) {
		console.error('Error parsing payment data:', error);
		return {
			acquirer: {},
			order: {},
			merchant: {},
		};
	}
};

// The CVV field is rendered disabled when the saved card is charged through N-Genius's stored
// token (recaptureCsc:false), so no CVV is collected and it must not be required to submit.
function isCvvSkipped() {
	const cvvInput = document.getElementById('cvv');
	return Boolean(cvvInput && cvvInput.disabled);
}

document.addEventListener('DOMContentLoaded', () => {
	// Get payment data safely
	const { order: orderData, acquirer: acquirerData, merchant: merchantData } = getPaymentData();
	const btn = document.getElementById('submit');

	if (btn) {
		btn.addEventListener('click', async (event) => {
			event.preventDefault();
			btn.disabled = true;
			btn.classList.add('button-disabled');

			try {
				// Check if CVV is present
				let cvv = document.getElementById('cvv') ? document.getElementById('cvv').value : '';
				let cvvPresent = cvv;
				if (!cvvPresent) {
					const cvvInput = document.querySelector('input[type="password"], input[name="cvv"], #cvv, #cardCode');
					cvv = cvvInput ? cvvInput.value : '';
				}
				// Check for multiple possible error element IDs
				const cvvErrorElem = document.getElementById('errorrowcvv') || document.getElementById('cvv-error');
				if (!cvv && !isCvvSkipped()) {
					if (cvvErrorElem) {
						cvvErrorElem.textContent = 'CVV is required';
						cvvErrorElem.style.display = 'inline';
					} else {
						alert('CVV is required');
					}
					btn.disabled = false;
					btn.classList.remove('button-disabled');
					return false;
				} else if (cvvErrorElem) {
					cvvErrorElem.textContent = '';
					cvvErrorElem.style.display = 'none';
				}

				let data = {
					cvv: cvv,
					orderId: orderData._id,
					acquirer: acquirerData,
					merchant: merchantData,
				};

				// Process payment through secure API
				await processSecureCardTokenPayment(data);
				// }
			} catch (error) {
				console.error('Error processing payment:', error);
				alert('An error occurred while processing your payment. Please try again.');
			} finally {
				btn.disabled = false;
				btn.classList.remove('button-disabled');
			}
		});
	}
});

// Process secure card token payment
async function processSecureCardTokenPayment(data) {
	try {
		// Show loader
		const loader = document.getElementById('loaderview');
		if (loader) {
			loader.style.display = 'flex';
		}

		
		const paymentData = {
			pay_type: 'CARDS',
			cardType: 'CC',
			cardTokenEnabled: true,
			cardCvv: data.cvv,
			saved_card_flag: 0,
			orderid: data.orderId,
			acquirer: data.acquirer,
			merchant: data.merchant,
		};

		const encryptedPayload = await cryptoUtils.encryptJSON(paymentData, { aud: CheckoutCrypto.AUD.PAYMENT_SEAMLESS, tid: String(data.orderId) });

		const finalPayload = {
			payload: encryptedPayload,
		};

		const paymentResponse = await fetch(`/api/payment/seamless/${data.orderId}`, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
			},
			body: JSON.stringify(finalPayload),
		});

		if (!paymentResponse.ok) {
			throw new Error(`Payment failed with status: ${paymentResponse.status}`);
		}

		const paymentResult = await paymentResponse.json();

		//Handle payment response
		if (paymentResult.data?.action_url) {
			window.location.href = paymentResult.data.action_url;
			return;
		}

		if (paymentResult.data?.redirect_url) {
			window.location.href = paymentResult.data.redirect_url;
			return;
		}

		alert('Payment processed successfully!');
		
	} catch (error) {
		console.error('Error processing payment:', error);
		alert(error.message || 'An error occurred while processing your payment. Please try again.');
		
		// Hide loader on error
		const loader = document.getElementById('loaderview');
		if (loader) {
			loader.style.display = 'none';
		}
	}
}



