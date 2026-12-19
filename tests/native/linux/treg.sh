#!/bin/sh
# Starts a stand-in for treg.to with a certificate made for this run. Run as root.
set -eu
folder=/srv/treg
install -d "$folder"
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=Workbench test" -keyout "$folder/ca.key" -out "$folder/ca.pem" 2> /dev/null
openssl req -newkey rsa:2048 -nodes -subj "/CN=treg.to" -keyout "$folder/key.pem" -out "$folder/request.pem" 2> /dev/null
printf 'subjectAltName=DNS:treg.to\nextendedKeyUsage=serverAuth\n' > "$folder/names"
openssl x509 -req -in "$folder/request.pem" -CA "$folder/ca.pem" -CAkey "$folder/ca.key" -CAcreateserial -days 2 -extfile "$folder/names" -out "$folder/cert.pem" 2> /dev/null
chmod 644 "$folder/ca.pem"
echo "127.0.0.1 treg.to" >> /etc/hosts
node tests/native/linux/treg.mjs "$folder" &
