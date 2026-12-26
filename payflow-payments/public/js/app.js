// Basic interaction for the button
document.getElementById('buyButton').addEventListener('click', function () {
	alert('Thank you for your interest in ' + '<%= product.name %>!');
});
