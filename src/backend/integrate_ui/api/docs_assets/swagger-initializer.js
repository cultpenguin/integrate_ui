// Start-up of the self-hosted Swagger UI (see api/docs_page.py). Same-origin only.
window.ui = SwaggerUIBundle({
  url: "/api/openapi.json",
  dom_id: "#swagger-ui",
  presets: [SwaggerUIBundle.presets.apis],
  persistAuthorization: false,
  validatorUrl: null, // never contact validator.swagger.io
  // The bundled Swagger UI (4.15.5) accepts only OpenAPI 3.0.n, FastAPI emits 3.1.0. For display only, this page
  // reads the document as 3.0.3; the document served at /api/openapi.json (the contract) is not changed.
  responseInterceptor: function (response) {
    if (response.url.endsWith("/api/openapi.json")) {
      try {
        var spec = JSON.parse(response.text);
        spec.openapi = "3.0.3";
        response.text = JSON.stringify(spec);
        response.data = response.text;
      } catch (error) {
        // leave the response as it is; Swagger UI then shows its own error
      }
    }
    return response;
  },
});
