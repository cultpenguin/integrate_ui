"""Errors of the job runner. The messages are constant; the HTTP layer maps the types (`api/project.py`)."""


class NoSuchJob(Exception):
    """No job with this id (never made, evicted, or its project was closed)."""


class TooManyJobs(Exception):
    """The registry is full of running or queued jobs."""


class NoJobResult(Exception):
    """The job has not finished with a result."""


class InvalidJobRequest(Exception):
    """A valid-looking request that does not fit the jobs it names (an index outside the posterior, ...)."""


class NotEnoughDisk(Exception):
    """The estimated file does not fit the free space of the project's file system."""


class NotEnoughMemory(Exception):
    """The estimated run needs more memory than is available."""
