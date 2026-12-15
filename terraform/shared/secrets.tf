resource "aws_ssm_parameter" "pdf_password" {
  name        = "/cashight/prod/pdf-password"
  description = "PDF statement password(s) for parser-worker; JSON map or plain string"
  type        = "SecureString"
  value       = "PLACEHOLDER — set out of band"

  lifecycle {
    ignore_changes = [value]
  }
}

resource "aws_ssm_parameter" "gemini_api_key" {
  name        = "/cashight/prod/gemini-api-key"
  description = "Gemini API key for summary-api"
  type        = "SecureString"
  value       = "PLACEHOLDER — set out of band"

  lifecycle {
    ignore_changes = [value]
  }
}
