namespace SplitEverything.Api.Infrastructure;

public static class AppVersionHeader
{
    public const string Name = "X-App-Version";

    public static string Current => Environment.GetEnvironmentVariable("APP_VERSION") ?? "dev";

    public static IApplicationBuilder UseAppVersionHeader(this IApplicationBuilder app)
        => app.Use((context, next) =>
        {
            context.Response.OnStarting(() =>
            {
                context.Response.Headers[Name] = Current;
                return Task.CompletedTask;
            });
            return next(context);
        });
}
