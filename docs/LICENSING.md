# Using HF Zero

The [HF Zero Community License 1.0](../LICENSE) makes the source available.
Personal use, internal commercial use and production for clients are free of charge.
The license reserves the right to offer the engine as a monetized service.
The hosted-service restriction falls outside the [Open Source Definition](https://opensource.org/osd).
The license text controls if an example here is unclear.

| Scenario | HF Zero terms |
| --- | --- |
| A freelancer sells rendered videos or reusable templates | Free |
| A large company renders marketing videos for its own teams | Free |
| An agency collects assets, produces a film, takes feedback and invoices the client | Free |
| A studio runs its own private farm on rented hardware | Free |
| A hobbyist offers an unmonetized public demo | Free |
| A developer distributes a modified CLI and marks the changes | Free under the redistribution terms |
| A vendor sells a hosted render API by the minute | Separate paid service license |
| Subscribers customize a template and click Export in a paid app | Separate paid service license |
| A generation platform sells credits and invokes the engine behind the scenes | Separate paid service license |
| A reseller bundles customer-controlled rendering under another brand | Separate paid service license |
| A paid service also offers trial credits | The provider needs the same service license |

For service licensing, contact the maintainer through the repository where you obtained this release.
Include the kind of access you will provide and the organization that will operate it.
Do not put credentials, private agreements or customer materials in a public issue.

## Dependencies

This license applies only to the original HF Zero work. Check the specific third-party tools, codecs, models, fonts and materials used in your deployment.

- [GSAP](https://gsap.com/standard-license/) has its own terms, including restrictions on certain competing visual animation builders. A paid HF Zero service license cannot grant rights to third-party software.
- [Hyperframes](https://github.com/heygen-com/hyperframes) provides the optional official compatibility path.
- [ZeroChrome](https://github.com/codejunkie99/zerochrome/blob/7314f7168bce61e7de83dfa598fbcb44548b20d1/LICENSE) uses a separate license with restrictions involving Anthropic and Claude. Its code is outside this distribution. Check those terms before enabling its extensions.
- If your own project uses Remotion, its [licensing rules](https://www.remotion.dev/docs/license/faq) apply independently. HF Zero's core render path does not require Remotion.
- Each FFmpeg build has its own configuration. Check the [FFmpeg licensing information](https://ffmpeg.org/legal.html) when distributing a build. The HF Zero archives do not include FFmpeg.
- [Rattle and AnTT](https://github.com/anthropics/rattle) are external build tools. The lockfiles record JS and Rust dependency versions.
