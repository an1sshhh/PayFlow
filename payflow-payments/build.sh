npm run build

mv dist/ new_sit_hosted_page/
zip -r new_sit_hosted_page.zip new_sit_hosted_page/ 
rm -rf new_sit_hosted_page/
echo "new_sit_hosted_page.zip"