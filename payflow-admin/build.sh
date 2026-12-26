npm run build
cd server/
npm run build

mkdir -p build/dist
cp -r ../dist/vms-admin/browser/* build/dist/
cp -rf views/ build/views/
cp -rf public/ build/public/
mv build/ vepay_new_admin_panel/
zip -r vepay_new_admin_panel.zip vepay_new_admin_panel/
mv vepay_new_admin_panel.zip ../
cd ../
echo "vepay_new_admin_panel.zip"