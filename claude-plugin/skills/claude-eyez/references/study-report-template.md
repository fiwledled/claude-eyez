# Study report template (example)

Use the user's language. Example in Portuguese for a YouTube video studied via captions:

---

## Como funciona o Native Messaging — resumo do estudo

**Fonte:** "Native Messaging explained" — Canal Exemplo · 18m42s · https://youtu.be/VIDEO_ID
**Obtido via:** legendas automáticas (en) · arquivos temporários apagados

### TL;DR
Native Messaging permite que uma extensão converse com um programa local via stdin/stdout, sem abrir portas de rede. O navegador só inicia programas registrados e só para extensões autorizadas no manifesto.

### Pontos-chave
1. O host é registrado por um manifesto JSON com `allowed_origins` — [02:10](https://youtu.be/VIDEO_ID?t=130)
2. Cada mensagem tem 4 bytes de tamanho + JSON UTF-8 — [05:47](https://youtu.be/VIDEO_ID?t=347)
3. Limite de 1 MB do host para a extensão — [07:02](https://youtu.be/VIDEO_ID?t=422)
4. …

### Passo a passo mostrado no vídeo
```bash
# comandos exatamente como aparecem no vídeo
```

### Como aplicar no seu projeto
- …

### Ressalvas
- Legendas automáticas: alguns nomes técnicos podem ter sido transcritos errado ("nativ messaging" → corrigido para "Native Messaging").
- Li 2 de 3 páginas do transcript; a parte final (Q&A) não foi coberta.

Quer que eu transforme isso em um checklist ou em código no seu projeto?
