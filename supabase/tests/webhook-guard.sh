#!/bin/bash
# Teste da Etapa 1: o webhook precisa IGNORAR os ecos do proprio Elos, sem chamar IA e sem gravar nada.
# Uso: bash supabase/tests/webhook-guard.sh
# Se o webhook exigir token, rode antes:  export ZAPI_CLIENT_TOKEN="..."   (nunca cole o valor em chat)
URL="https://hiwrscxyclsovfbnzmwn.supabase.co/functions/v1/whatsapp-webhook"
HDR=()
[ -n "$ZAPI_CLIENT_TOKEN" ] && HDR=(-H "client-token: $ZAPI_CLIENT_TOKEN")
ELOS=5511910988988
USER_FAKE=5511999990000
pass=0; fail=0
run() { # nome, esperado, corpo
  out=$(curl -s -m 20 -X POST "$URL" -H 'Content-Type: application/json' "${HDR[@]}" -d "$3")
  if echo "$out" | grep -q "$2"; then echo "PASS  $1  ->  $out"; pass=$((pass+1)); else echo "FAIL  $1  ->  $out"; fail=$((fail+1)); fi
}
MSG='"contents":[{"@class":".TextContent","external_information":{"from_me":true,"status":"SENT","connected_phone":"'$ELOS'"},"type":"TEXT","message":"Anotado na sua agenda: Reuniao"}],"attachments":[]'

run "eco do Elos para o usuario (from_me)" "echo_from_me" \
 '{"message":{"_id":"TESTE-ECO-1","created_by":"CONWAY","metadata":{"from_api":true,"from_me":true,"moment":'$(date +%s)'000},"sender":{"identifier":"'$ELOS'","name":"Elos"},"recipient":{"identifier":"'$USER_FAKE'"},'"$MSG"'}}'

run "eco do Elos para si mesmo (o ciclo do loop)" "echo_from_me" \
 '{"message":{"_id":"TESTE-ECO-2","created_by":"CONWAY","metadata":{"from_api":false,"from_me":true,"moment":'$(date +%s)'000},"sender":{"identifier":"'$ELOS'","name":"Elos"},"recipient":{"identifier":"'$ELOS'"},'"$MSG"'}}'

run "remetente e o numero do Elos, sem marca from_me" "own_number" \
 '{"message":{"_id":"TESTE-ECO-3","created_by":"CONWAY","metadata":{"from_api":false,"from_me":false,"moment":'$(date +%s)'000},"sender":{"identifier":"'$ELOS'","name":"Elos"},"recipient":{"identifier":"'$USER_FAKE'"},"contents":[{"@class":".TextContent","external_information":{"from_me":false,"connected_phone":"'$ELOS'"},"type":"TEXT","message":"teste"}],"attachments":[]}}'

run "remetente e o Elos sem o 55 e sem o nono digito" "own_number" \
 '{"message":{"_id":"TESTE-ECO-4","created_by":"CONWAY","metadata":{"from_me":false,"moment":'$(date +%s)'000},"sender":{"identifier":"1110988988","name":"Elos"},"contents":[{"@class":".TextContent","type":"TEXT","message":"teste"}],"attachments":[]}}'

echo; echo "Resultado: $pass passaram, $fail falharam"
[ "$fail" -eq 0 ]
