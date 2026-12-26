npm run build
cd server/
npm run build

mkdir -p build/dist
cp -r dist/. build/dist/
cp -rf views/ build/views/
cp -rf public/ build/public/
mv build/ payflow_new_admin_panel/
zip -r payflow_new_admin_panel.zip payflow_new_admin_panel/
mv payflow_new_admin_panel.zip ../
cd ../
echo "payflow_new_admin_panel.zip"
