{{- define "byo.labels" -}}
app.kubernetes.io/managed-by: anchor-byo-team
anchor.dev/team: {{ .Values.team | quote }}
{{- end -}}
